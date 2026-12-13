// Kandydaci odpuszczeni przez model (pole decyzji `passed`) i ich późniejsze rozliczenie.
// Stan trzymany jest w book.passed (ten sam plik stanu co reszta księgi głównego portfela):
//   {version, counter, items:[...], played:{<orderId>:{h0,h1,h3}}}
// Wynik hipotetyczny: otwarcie pierwszej pełnej świecy po otrzymaniu decyzji, koszty i pożyczka jak w silniku
// (directionalReturn z kierunek.mjs, prowizja z engine.fee), wyjście na zamknięciu sesji wejścia (h0)
// oraz 1. i 3. kolejnej sesji (h1, h3). Dywidendy pominięte. Nadwyżka = wynik netto minus wynik SMH
// w tym samym kierunku, od tej samej świecy do tego samego zamknięcia.
import { directionalReturn, borrowFraction } from './kierunek.mjs'

export const horizons = {h0:0, h1:1, h3:3}
const names = Object.keys(horizons)
const defaultAmount = 2500
const round = (x,d=4) => Number.isFinite(x) ? Number(x.toFixed(d)) : null
const mean = rows => rows.length ? rows.reduce((n,x)=>n+x,0)/rows.length : null

function median(values) {
    const rows = values.filter(Number.isFinite).sort((a,b)=>a-b)
    if (!rows.length) return null
    const mid = rows.length>>1
    return rows.length%2 ? rows[mid] : (rows[mid-1]+rows[mid])/2
}

function store(book) {
    return book.passed ??= {version:1, counter:0, items:[], played:{}}
}

function netPct(engine, side, entry, entryDay, exit, exitDay) {
    const borrow = side==='short' ? borrowFraction(entryDay,exitDay) : 0
    return directionalReturn(side,entry,exit,engine.fee,0,borrow)*100
}

// Zamknięcie sesji `day` znane dopiero po ostatniej świecy (zamkniętej do chwili `now`); brak = jeszcze nie rozliczone.
// Warunek czasu jest potrzebny, gdy silnik ma wszystkie świece okresu (odtwarzanie historii), a księga stoi w przeszłości.
function closeBar(engine, symbol, day, now) {
    const bar = engine.bars[symbol]?.[day]?.[engine.barCount(day)-1]
    return bar && bar.at+engine.barMs<=now ? bar : null
}

function measure(engine, {symbol, side, entryDay, entryIndex, price, amount}, name, now) {
    const exitDay = engine.days[engine.days.indexOf(entryDay)+horizons[name]]
    if (!exitDay) return null
    const stock = closeBar(engine,symbol,exitDay,now)
    const smhIn = engine.bars.SMH?.[entryDay]?.[entryIndex]
    const smhOut = closeBar(engine,'SMH',exitDay,now)
    if (!stock || !smhIn || !smhOut || !(price>0)) return null
    const pct = netPct(engine,side,price,entryDay,stock.close,exitDay)
    const smh = netPct(engine,side,smhIn.open,entryDay,smhOut.close,exitDay)
    return {day:exitDay, knownAt:engine.iso(stock.at+engine.barMs), pct:round(pct), smhPct:round(smh),
        excessPp:round(pct-smh), pnlUsd:round(pct/100*amount,2)}
}

// Rejestruje kandydatów z decyzji. Wywołaj po poprawnym zapisie decyzji (state.cursor = czas kontroli).
// Ten sam ticker i kierunek w tej samej sesji liczy się raz (pierwsza kontrola), kolejne zwiększają `repeats`.
export function registerPassed(book, engine, state, decision, {decisionNumber=null, submittedAt=state.cursor}={}) {
    const list = decision?.passed
    const out = {added:0, repeats:0, skipped:0}
    if (!Array.isArray(list) || !list.length) return out
    const opened = new Set((decision.actions??[]).filter(a=>a.action==='long'||a.action==='short').map(a=>a.id+':'+a.action))
    const day = engine.currentDay(state)
    const dayIndex = engine.days.indexOf(day)
    const effectiveAt = Math.ceil(submittedAt/engine.barMs)*engine.barMs
    const entryDay = engine.days.slice(dayIndex).find(d=>effectiveAt<engine.stamp(d,'09:30')+engine.barCount(d)*engine.barMs) ?? null
    const entryIndex = entryDay ? Math.max(0,(effectiveAt-engine.stamp(entryDay,'09:30'))/engine.barMs) : null
    const amount = round(median(state.orders.filter(o=>o.entry).map(o=>o.budgetUsd)) ?? defaultAmount,2)
    const data = store(book)
    for (const p of list) {
        const symbol = engine.codes[p.id]
        if (!symbol || !['long','short'].includes(p.side) || !Number.isFinite(p.pWin) || opened.has(p.id+':'+p.side)) {
            out.skipped++
            continue
        }
        const known = data.items.find(i=>i.id===p.id&&i.side===p.side&&i.day===day)
        if (known) {
            known.repeats++
            out.repeats++
            continue
        }
        const last = engine.closedBars(state,symbol).at(-1)
        data.items.push({id:p.id, key:'K'+String(++data.counter).padStart(3,'0'), symbol, side:p.side, pWin:p.pWin,
            reason:String(p.reason??'').slice(0,120), decisionNumber, day, at:engine.iso(state.cursor), seen:state.seen,
            lastBar:last?{at:engine.iso(last.at),close:round(last.close,4)}:null,
            submittedAt:engine.iso(submittedAt), entryDay, entryIndex, amountUsd:amount, repeats:0, result:{}})
        out.added++
    }
    return out
}

// Rozlicza kandydatów i zagrane transakcje na świecach zamkniętych do chwili `now` (domyślnie kursor stanu silnika).
// Bezpieczne do wielokrotnego wywołania.
export function settlePassed(book, engine, now=book.engine?.cursor ?? Infinity) {
    const data = book.passed
    if (!data) return {settled:0}
    let settled = 0
    for (const item of data.items) {
        if (item.done || !item.entryDay) continue
        const first = engine.bars[item.symbol]?.[item.entryDay]?.[item.entryIndex]
        if (!first) continue
        for (const name of names) {
            if (item.result[name]) continue
            const result = measure(engine,{symbol:item.symbol,side:item.side,entryDay:item.entryDay,
                entryIndex:item.entryIndex,price:first.open,amount:item.amountUsd},name,now)
            if (result) {item.result[name]=result;settled++}
        }
        item.done = names.every(name=>item.result[name])
    }
    for (const order of book.engine?.orders??[]) {
        if (!order.entry) continue
        const played = data.played[order.orderId] ??= {}
        if (played.done) continue
        const index = engine.bars[order.symbol]?.[order.entry.day]?.findIndex(b=>b&&engine.iso(b.at)===order.entry.bar)
        if (!(index>=0)) continue
        for (const name of names) {
            if (played[name]) continue
            const result = measure(engine,{symbol:order.symbol,side:order.side,entryDay:order.entry.day,
                entryIndex:index,price:order.entry.price,amount:order.budgetUsd},name,now)
            if (result) {played[name]=result;settled++}
        }
        played.done = names.every(name=>played[name])
    }
    return {settled}
}

function horizonStats(rows) {
    if (!rows.length) return null
    return {n:rows.length, meanPct:round(mean(rows.map(r=>r.pct)),3), meanExcessPp:round(mean(rows.map(r=>r.excessPp)),3),
        winRate:round(rows.filter(r=>r.pct>0).length/rows.length,3)}
}

function calibration(items) {
    const rows = items.filter(i=>i.result.h0).map(i=>({p:i.pWin, win:i.result.h0.pct>0?1:0}))
    if (!rows.length) return null
    const rate = mean(rows.map(r=>r.win))
    return {horizon:'h0', n:rows.length, meanP:round(mean(rows.map(r=>r.p)),3), winRate:round(rate,3),
        brier:round(mean(rows.map(r=>(r.p-r.win)**2))), brierBase:round(rate*(1-rate))}
}

// Agregat dla księgi: odpuszczeni kontra zagrani na tych samych horyzontach oraz kalibracja pWin odpuszczonych.
// `at` (ISO) ogranicza do wyników znanych w tej chwili; `state` dodaje zrealizowany wynik zagranych transakcji.
export function passedStats(book, state=null, at=null) {
    const data = book.passed
    const limit = at ? Date.parse(at) : Infinity
    const known = row => row && Date.parse(row.knownAt)<=limit
    // Older rows had only the market-data cutoff, so their denominator cannot be compared fairly.
    const items = (data?.items??[]).filter(i=>i.submittedAt && Date.parse(i.submittedAt)<=limit)
    const view = (rows,name) => rows.map(r=>r.result?.[name] ?? r[name]).filter(known)
    const playedRows = Object.values(data?.played??{})
    const closed = (state?.orders??[]).filter(o=>o.exit&&Date.parse(o.exit.knownAt)<=limit)
    const settledItems = items.map(i=>({...i,result:Object.fromEntries(names.filter(n=>known(i.result[n])).map(n=>[n,i.result[n]]))}))
    return {
        registered:items.length+items.reduce((n,i)=>n+i.repeats,0), unique:items.length,
        passed:Object.fromEntries(names.map(n=>[n,horizonStats(view(items,n))])),
        played:{n:closed.length, realizedMeanPct:closed.length?round(mean(closed.map(o=>o.exit.pnl/o.budgetUsd*100)),3):null,
            ...Object.fromEntries(names.map(n=>[n,horizonStats(view(playedRows,n))]))},
        calibration:calibration(settledItems)
    }
}

// Zwięzła postać dla Sola: kilka liczb, niezależnie od liczby kandydatów. Brak danych = undefined.
export function passedDigest(book, state=null, at=null) {
    if (!book.passed?.items.length) return undefined
    const s = passedStats(book,state,at)
    const pick = (block,field) => Object.fromEntries(names.map(n=>[n,block[n]?.[field]??null]))
    const cal = s.calibration
    return {n:s.unique, settled:Object.fromEntries(names.map(n=>[n,s.passed[n]?.n??0])),
        meanPct:{passed:pick(s.passed,'meanPct'), played:pick(s.played,'meanPct')},
        vsSmhPp:{passed:pick(s.passed,'meanExcessPp'), played:pick(s.played,'meanExcessPp')},
        brier:cal?{n:cal.n, passed:cal.brier, base:cal.brierBase, winRate:cal.winRate}:null}
}
