import {syntheticHistory} from './fixture-us.mjs'
import {existsSync} from 'node:fs'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const root=fileURLToPath(new URL('.',import.meta.url))
const path=file=>pathToFileURL(join(root,file)).href
const {createIntradayEngine}=await import(path('intraday-engine.mjs'))
const {reconcile,storeDecision,scheduleDays,packOf}=await import(path('portfel-intraday.mjs'))
const {traded}=await import(path('intraday-feed.mjs'))
const {modelDecision,invokeModel}=await import(path('intraday-modele.mjs'))
const {regularOpen}=await import(path('sesje.mjs'))
const history=syntheticHistory()
history.AMD.bars.at(-1).close=100
const day='2026-11-23', nextDay='2026-11-24', minute=60_000, bar=5*minute
const t=(minutes,d=day)=>regularOpen(d)+minutes*minute
const iso=time=>new Date(time).toISOString()
const calendar=scheduleDays(day)
const series=(d,c0,c1,c2)=>Array.from({length:78},(_,i)=>{
    const open=[100,c0,c1][i]??c2, close=[c0,c1,c2][i]??c2
    return {at:t(5*i,d),open,high:Math.max(open,close)+1,low:Math.min(open,close)-1,close,volume:1000+i}
})
const source=Object.fromEntries([...traded,'SPY','QQQ','SMH','^VIX','^VXN'].map(s=>[
    s,{byDay:{[day]:s==='MU'?series(day,101,105,110):s==='NVDA'?series(day,99,96,91):series(day,100,102,102),
        [nextDay]:series(nextDay,100,100,100)},splits:{}}
]))
const n=(id,at,accessibleAt,ids)=>({id,at:iso(at),accessibleAt:iso(accessibleAt),ids,
    url:'https://example.com/'+id,text:'Synthetic headline '+id,kind:'synthetic'})
const events=[n('QUIET_VRT',t(-45),t(-44),['VRT']),
    ...Array.from({length:39},(_,i)=>n('M'+i,t(-35)+i*1000,t(-34)+i*1000,[])),
    n('MU_BREAK',t(6),t(11),['MU']),
    n('FUTURE',t(16),t(17),['MU'])]
const earnings={observedAt:iso(t(-35)),events:[{symbol:'MU',date:day,phase:'po sesji',status:'potwierdzony przez emitenta'},
    {symbol:'NVDA',date:nextDay,phase:'przed sesją',status:'prognoza Nasdaq'}]}
const engine=createIntradayEngine({source,history,calendar,live:true,events,context:{earningsCalendar:earnings}})
const data={earningsCalendar:earnings,errors:{sec:'Syntetyczny brak danych'},newsCount:45,
    supplemental:{at:iso(t(-35)),sources:{optionSignals:[
        {symbols:['MU'],id:'OPTION-MU'},{symbols:['NVDA'],id:'OPTION-NVDA'}],social:[{handle:'test'}]},research:{MU:{recentFilings:[{form:'4'}]},NVDA:{recentFilings:[]}}}}
const book={engine:engine.newState(),wake:[]}
const nowPacket=(minutes,d=day)=>packOf(engine,book.engine,t(minutes,d),data,book)
const store=(input,decision,minute,d=day)=>storeDecision(book,engine,input,{decision,trace:{synthetic:true}},t(minute,d))
const base={mode:'watch',notes:'Syntetyczny test.',next:'10:30',wake:['expire','news','exit'],actions:[]}
const submit=(id,type,price,stopLoss,action='long')=>({id,action,budgetUsd:1000,entry:{type,...(price?{price}:{})},
    stopLoss,reason:'Synthetic test.',holdSessions:1,expiresAt:'09:45',pWin:0.5,expectedPct:0.3,invalidation:'Synthetic invalidation.'})
const start=nowPacket(-30)
assert.equal(start.candles.MU.length,0)
assert.equal(start.earnings.events[0].status,'potwierdzony przez emitenta')
assert.equal(start.earnings.events[1].status,'prognoza Nasdaq')
assert.ok(start.news.some(row=>row.id==='QUIET_VRT'))
assert.ok(!start.news.some(row=>row.id==='FUTURE'))
assert.ok(Object.keys(start.stocks).length===13)
const unknownReport=packOf(engine,book.engine,t(-30),{...data,supplemental:{at:iso(t(30))}},book)
assert.equal(unknownReport.supplemental,null)
console.log('1. Przed otwarciem: 13 spółek, starszy istotny news, dwa typy dat wyników i blokada raportu z przyszłości.')
store(start,{...base,mode:'trade',actions:[submit('MU','limit',95,93),submit('NVDA','limit',89,85),
    submit('AMD','market',null,101.5,'short')]},-25)
reconcile(book,engine,source,t(10))
const early=nowPacket(10)
assert.equal(early.candles.MU.length,2)
assert.ok(!early.news.some(row=>row.id==='MU_BREAK'))
assert.ok(book.reviewPending)
reconcile(book,engine,source,t(15))
const check=nowPacket(15)
assert.equal(check.candles.MU.length,3)
assert.equal(check.candles.MU.at(-1)[4],110)
assert.ok(check.news.some(row=>row.id==='MU_BREAK'))
assert.ok(!check.news.some(row=>row.id==='FUTURE'))
assert.equal(check.sourceErrors.sec,'Syntetyczny brak danych')
console.log('2. W trakcie sesji: świece 5m i wiadomość widoczne dopiero po faktycznym odczycie, wraz z brakami źródeł.')
const missed=check.feedback.results.find(row=>row.symbol==='MU')
const avoided=check.feedback.results.find(row=>row.symbol==='NVDA')
const stopped=check.feedback.results.find(row=>row.symbol==='AMD')
assert.equal(missed.status,'expired')
assert.equal(missed.observedPriceMove.directionalPct,10)
assert.equal(avoided.status,'expired')
assert.equal(avoided.observedPriceMove.directionalPct,-9)
assert.equal(stopped.reason,'stop-loss')
assert.ok(stopped.pnlUsd<0)
assert.equal(book.engine.orders.filter(o=>o.status==='expired'&&o.entry).length,0)
console.log('3. Limit MU wygasł przy ruchu +10%, limit NVDA wygasł przy ruchu −9%, short AMD rozliczył stratę na stopie.')

const calls=[]
let crossedGate=0
const options={cwd:tmpdir(),invoke:async(role,prompt)=>{
    calls.push(role)
    if(role==='luna') {
        crossedGate++
        await new Promise(resolve=>setImmediate(resolve))
        assert.equal(crossedGate,2,'Obie analizy powinny ruszyć równolegle')
        const details=JSON.parse(prompt.slice(prompt.lastIndexOf('\n')+1))
        assert.equal(details.candles.length,3)
        assert.ok(!details.news.some(row=>row.id==='FUTURE'))
        assert.ok(details.earnings.some(row=>row.symbol===details.id))
        assert.ok(details.supplemental.research)
        assert.deepEqual(details.supplemental.sources.optionSignals.map(item=>item.id),['OPTION-'+details.id])
        assert.equal(details.sourceErrors.sec,'Syntetyczny brak danych')
        return {model:'gpt-6-luna',reasoningEffort:'max',thread:'test-'+details.id,
            reply:{assessment:'Weryfikacja pakietu '+details.id,sourceIds:['price','earnings']}}
    }
    const context=JSON.parse(prompt.split('Pakiet JSON (ceny w USD)\n')[1].split('\n')[0])
    assert.deepEqual(context.candles.MU,check.candles.MU)
    assert.equal(context.feedback.results.length,3)
    if(calls.length===1) return {thread:'synthetic-sol-initial',reply:{questions:[
        {id:'MU',question:'Sprawdź wyniki i świece.'},{id:'NVDA',question:'Sprawdź ryzyko wyniku przed otwarciem.'}]}}
    assert.deepEqual(JSON.parse(prompt.split('\n').at(-1)).map(row=>[row.id,row.error ?? row.assessment]),[['MU','Weryfikacja pakietu MU'],['NVDA','Weryfikacja pakietu NVDA']])
    return {thread:'synthetic-sol-final',reply:{...base,usedResearch:['MU'],lesson:{basedOn:[missed.id,avoided.id],
        finding:'Podobne limity wygasły przy różnych kierunkach ruchu.',
        change:'Porównać limit z wejściem na kolejnej pełnej świecy.',
        criterion:'Porównać wynik netto w 20 kolejnych parach.'}}}
}}
const output=await modelDecision(engine,book.engine,check,options)
assert.deepEqual(calls,['sol','luna','luna','sol'])
assert.deepEqual(output.decision.research.map(r=>[r.id,r.used]),[['MU',true],['NVDA',false]])
console.log('4. Obie Luny dostały wycinek spółki, terminy i kontekst. Sol dostał obie odpowiedzi, zapisał jedną jako wykorzystaną.')
const valid=storeDecision(book,engine,check,output,t(16))
assert.equal(valid.lesson.status,'saved')
const invalid=store(nowPacket(15),{...base,lesson:{basedOn:['T999'],finding:'Fałszywy ID',change:'Reguła',criterion:'Wynik'}},17)
assert.equal(invalid.lesson.status,'rejected')
assert.equal(book.hypotheses.length,1)
const disk=join(mkdtempSync(join(tmpdir(),'papier-feedback-')),'book.json')
writeFileSync(disk,JSON.stringify(book))
const restarted=JSON.parse(readFileSync(disk,'utf8'))
reconcile(restarted,engine,source,t(-30,nextDay))
const tomorrow=packOf(engine,restarted.engine,t(-30,nextDay),data,restarted)
assert.equal(tomorrow.feedback.hypotheses[0].id,valid.lesson.id)
assert.deepEqual(tomorrow.feedback.hypotheses[0].basedOn,[missed.id,avoided.id])
assert.equal(tomorrow.candles.MU.length,0)
console.log('5. Hipoteza zapisana i widoczna następnego dnia po odczycie stanu z dysku. Nieistniejące źródło odrzucone.')

const missingSource={...source,MRVL:{...source.MRVL,byDay:{}}}
const missingEngine=createIntradayEngine({source:missingSource,history,calendar,live:true,events})
const missingBook={engine:missingEngine.newState(),wake:[]}
reconcile(missingBook,missingEngine,missingSource,t(15))
const missing=packOf(missingEngine,missingBook.engine,t(15),data,missingBook)
assert.deepEqual(missing.candles.MRVL,[])
assert.equal(missing.stocks.find(row=>row.id==='MRVL').now,null)
assert.throws(()=>storeDecision(missingBook,missingEngine,missing,{decision:{...base,mode:'trade',
    actions:[submit('MRVL','market',null,1)]}},t(16)),/MRVL · brak aktualnej świecy/u)
console.log('6. Gdy brakuje świec MRVL, pakiet pokazuje brak, a silnik odrzuca nowe wejście.')

// ---- Prognozy, odpuszczeni kandydaci i kalibracja (testy K1–K9) ----
const {registerPassed,settlePassed,passedStats,passedDigest}=await import(path('intraday-kandydaci.mjs'))
const {calibrationOf,feedbackOf}=await import(path('intraday-feedback.mjs'))
const near=(actual,expected,message,eps=5e-4)=>assert.ok(Math.abs(actual-expected)<eps,(message??'')+' · '+actual+' zamiast '+expected)
const entryAction=(extra={})=>({id:'GOOGL',action:'long',budgetUsd:500,entry:{type:'market'},stopLoss:50,holdSessions:1,
    reason:'Test prognozy.',pWin:0.55,expectedPct:0.6,invalidation:'Zamknięcie 5m poniżej 99.',...extra})
const attempt=(action,options,extra={})=>engine.apply(book.engine,{...base,mode:'trade',actions:[action],...extra},options)

// K1. Walidacja nowych pól wejścia.
for(const key of ['pWin','expectedPct','invalidation']) {
    const {[key]:_,...partial}=entryAction()
    assert.throws(()=>attempt(partial),/wymaga prognozy/u,'brak '+key)
}
for(const [field,value,pattern] of [['pWin',1.2,/pWin/u],['pWin',-0.1,/pWin/u],['pWin','0.5',/pWin/u],['pWin',Number.NaN,/pWin/u],
    ['expectedPct','duzo',/expectedPct/u],['expectedPct',150,/expectedPct/u],['expectedPct',Number.POSITIVE_INFINITY,/expectedPct/u],
    ['invalidation','',/invalidation/u],['invalidation','   ',/invalidation/u],['invalidation','x'.repeat(161),/invalidation/u],['invalidation',5,/invalidation/u]]) {
    assert.throws(()=>attempt(entryAction({[field]:value})),pattern,field+' = '+String(value).slice(0,12))
}
const filled=attempt(entryAction({pWin:0,expectedPct:-0.4,invalidation:'x'.repeat(160)}))
assert.deepEqual(filled.orders.at(-1).forecast,{pWin:0,expectedPct:-0.4,invalidation:'x'.repeat(160)})
const accepted=attempt(entryAction())
assert.deepEqual(accepted.orders.at(-1).forecast,{pWin:0.55,expectedPct:0.6,invalidation:'Zamknięcie 5m poniżej 99.'})
assert.equal(accepted.events.find(e=>e.kind==='submit'&&e.id==='GOOGL').pWin,0.55)
assert.deepEqual(engine.packet(accepted).active.find(row=>row.id==='GOOGL').forecast,accepted.orders.at(-1).forecast)
assert.equal(book.engine.orders.find(o=>o.id==='MU').forecast.pWin,0.5,'prognoza z decyzji trafia do zlecenia w stanie')
console.log('K1. Walidacja prognozy: brak pola, wartości spoza zakresu i zły typ odrzucone; poprawna trafia do zlecenia, zdarzenia i pakietu.')

// K2. Aktualizacja pWin przy update; poza zakresem odrzucona.
const update=extra=>engine.apply(accepted,{...base,mode:'trade',actions:[{id:'GOOGL',action:'update',stopLoss:60,reason:'Zmiana stopa.',...extra}]})
assert.throws(()=>update({pWin:2}),/pWin/u)
const revised=update({pWin:0.4})
assert.deepEqual(revised.orders.at(-1).forecastUpdates.map(row=>row.pWin),[0.4])
assert.equal(revised.orders.at(-1).forecast.pWin,0.55,'pierwotna prognoza zostaje do kalibracji')
assert.equal(update({}).orders.at(-1).forecastUpdates,undefined)
console.log('K2. update z pWin zapisuje korektę obok pierwotnej prognozy; pWin spoza zakresu odrzucone.')

// K3. Stare decyzje bez pól: tryb zgodności i silnik bez wymogu odtwarzają je; podane wartości nadal są sprawdzane.
const legacy=entryAction()
delete legacy.pWin;delete legacy.expectedPct;delete legacy.invalidation
assert.equal(attempt(legacy,{forecast:'optional'}).orders.at(-1).forecast,undefined)
const lenient=createIntradayEngine({source,history,calendar,live:true,events,requireForecast:false})
const lenientBook={engine:lenient.newState(),wake:[]}
reconcile(lenientBook,lenient,source,t(15))
assert.equal(lenient.apply(lenientBook.engine,{...base,mode:'trade',actions:[legacy]}).orders.at(-1).status,'pending')
assert.throws(()=>lenient.apply(lenientBook.engine,{...base,mode:'trade',actions:[{...legacy,pWin:3}]}),/pWin/u)
{
    // Zapis kolejki bez prognozy (starsza decyzja) odtwarza się przez reconcile na silniku bez wymogu prognozy.
    const old={engine:lenient.newState(),wake:[]}
    reconcile(old,lenient,source,t(5))
    old.queue={effectiveAt:t(5),decision:{...base,mode:'trade',actions:[legacy]},decisionNumber:1,candidates:[]}
    reconcile(old,lenient,source,t(15))
    assert.ok(!old.engine.events.some(e=>e.kind==='decision-rejected'))
    assert.ok(old.engine.orders.some(o=>o.id==='GOOGL'&&o.forecast===undefined))
}
console.log('K3. Zapis bez prognozy odtwarza silnik z requireForecast:false (także przez reconcile) lub opcja forecast:"optional"; podana wartość spoza zakresu nadal odrzucona.')

// K4. Pole passed: poprawne przechodzi, błędne jest odrzucane czytelnym komunikatem.
const passedRow=(extra={})=>({id:'NVDA',side:'short',pWin:0.45,reason:'Za późno na wejście.',...extra})
const withPassed=list=>attempt(entryAction(),undefined,{passed:list})
assert.ok(withPassed([passedRow()]))
assert.ok(withPassed(null)&&withPassed([]))
assert.ok(withPassed(['VRT','MU','INTC','NBIS','SNDK','MSFT'].map(id=>passedRow({id}))))
assert.throws(()=>withPassed(['VRT','MU','INTC','NBIS','SNDK','MSFT','AVGO'].map(id=>passedRow({id}))),/najwyżej 6/u)
for(const [bad,pattern] of [[{id:'XXX'},/nieznany ticker/u],[{side:'flat'},/side/u],[{pWin:1.5},/pWin/u],[{pWin:'a'},/pWin/u],
    [{reason:''},/reason/u],[{reason:'x'.repeat(121)},/reason/u]]) assert.throws(()=>withPassed([passedRow(bad)]),pattern)
assert.throws(()=>withPassed([passedRow(),passedRow({reason:'Powtórka'})]),/już na liście/u)
assert.ok(withPassed([passedRow(),passedRow({side:'long'})]))
assert.throws(()=>engine.apply(book.engine,{...base,passed:'NVDA'}),/najwyżej 6/u)
console.log('K4. passed: do 6 pozycji, znany ticker, long/short, pWin 0–1, reason do 120 znaków, bez duplikatów kierunku.')

// K5. Rejestracja i rozliczenie odpuszczonych kandydatów na syntetycznych świecach z ręcznie policzonym wynikiem.
const K=calendar.slice(0,4)   // wejście w K[0]; h0 = zamknięcie K[0], h1 = K[1], h3 = K[3]
const tK=(minutes,d=K[0])=>regularOpen(d)+minutes*minute
const flat=(d,px,close=px,open=px)=>Array.from({length:78},(_,i)=>({at:tK(5*i,d),open,high:Math.max(open,close)+1,low:Math.min(open,close)-1,
    close:i===77?close:px,volume:1000}))
// Dzień wejścia: stała cena do ostatniej świecy; zamknięcia kolejnych sesji ustalone ręcznie.
const prices={NVDA:[[100,102],[104],[105],[110]],MU:[[200,190],[195],[199],[210]],SMH:[[100,101],[102],[103],[98]]}
const kSource=Object.fromEntries([...traded,'SPY','QQQ','SMH','^VIX','^VXN'].map(sym=>[sym,{splits:{},byDay:Object.fromEntries(calendar.map((d,i)=>{
    const row=prices[sym]?.[i]
    return [d,i>3||!row?flat(d,100):i===0?flat(d,row[0],row[1],row[0]):flat(d,row[0])]
}))}]))
const kEngine=createIntradayEngine({source:kSource,history,calendar,live:true,events})
const kBook={engine:kEngine.newState(),wake:[]}
reconcile(kBook,kEngine,kSource,tK(15))
assert.equal(kBook.engine.seen,3)
const first=registerPassed(kBook,kEngine,kBook.engine,{...base,passed:[
    {id:'NVDA',side:'long',pWin:0.6,reason:'Za drogo po wzroście.'},{id:'MU',side:'short',pWin:0.4,reason:'Brak katalizatora.'},
    {id:'VRT',side:'long',pWin:0.5,reason:'Bez przewagi.'}]},{decisionNumber:1})
assert.deepEqual(first,{added:3,repeats:0,skipped:0})
const nvda=kBook.passed.items.find(i=>i.id==='NVDA')
assert.equal(nvda.amountUsd,2500,'brak transakcji = 2500 USD')
assert.deepEqual([nvda.day,nvda.entryDay,nvda.entryIndex,nvda.seen],[K[0],K[0],3,3])
assert.equal(nvda.at,iso(tK(15)))
assert.deepEqual(nvda.lastBar,{at:iso(tK(10)),close:100},'ostatnia widoczna świeca 09:40–09:45')
// Ten sam ticker i kierunek w tej samej sesji liczy się raz; kierunek otwierany w tej samej decyzji nie jest odpuszczony.
assert.deepEqual(registerPassed(kBook,kEngine,kBook.engine,{...base,passed:[{id:'NVDA',side:'long',pWin:0.9,reason:'Znowu.'}]}),{added:0,repeats:1,skipped:0})
assert.equal(nvda.repeats,1)
assert.equal(nvda.pWin,0.6)
const conflict={engine:kEngine.newState(),wake:[]}
assert.deepEqual(registerPassed(conflict,kEngine,conflict.engine,{...base,actions:[{id:'NVDA',action:'long'}],
    passed:[{id:'NVDA',side:'long',pWin:0.5,reason:'a'},{id:'NVDA',side:'short',pWin:0.4,reason:'b'}]}),{added:1,repeats:0,skipped:1})
assert.equal(registerPassed({},kEngine,kBook.engine,base).added,0)
// Dwie zagrane transakcje (1000 i 3000 USD) wchodzą na tym samym otwarciu, więc mediana kwot = 2000 USD.
let traders=kBook.engine
for(const [id,side,budgetUsd] of [['NVDA','long',1000],['MU','short',3000]]) traders=kEngine.apply(traders,{...base,mode:'trade',
    actions:[{id,action:side,budgetUsd,entry:{type:'market'},holdSessions:1,reason:'Test.',pWin:0.5,expectedPct:0.5,invalidation:'Test.'}]})
kBook.engine=traders
reconcile(kBook,kEngine,kSource,tK(20))
assert.deepEqual(kBook.engine.orders.map(o=>[o.id,o.status,o.entry.price]),[['NVDA','open',100],['MU','open',200]])
registerPassed(kBook,kEngine,kBook.engine,{...base,passed:[{id:'GOOGL',side:'long',pWin:0.3,reason:'Płaski ruch.'}]},{decisionNumber:2})
const googl=kBook.passed.items.find(i=>i.id==='GOOGL')
assert.deepEqual([googl.amountUsd,googl.entryIndex],[2000,4])
assert.equal(settlePassed(kBook,kEngine).settled,0,'przed zamknięciem nic nie jest rozliczone')
reconcile(kBook,kEngine,kSource,tK(390))
settlePassed(kBook,kEngine)  // przy wpiętym reconcile rozliczenie zrobiło się już wcześniej; wywołanie jest idempotentne
assert.ok(kBook.passed.items.every(i=>i.result.h0),'wszyscy rozliczeni na zamknięciu pierwszej sesji')
const result=id=>kBook.passed.items.find(i=>i.id===id).result
const h0={NVDA:result('NVDA').h0,MU:result('MU').h0,VRT:result('VRT').h0}
near(h0.NVDA.pct,1.7962,'NVDA long h0');near(h0.NVDA.smhPct,0.7982,'SMH long h0');near(h0.NVDA.excessPp,0.9980,'NVDA nadwyżka h0')
near(h0.MU.pct,4.7968,'MU short h0');near(h0.MU.smhPct,-1.2092,'SMH short h0, kierunek shorta');near(h0.MU.excessPp,6.0060,'MU nadwyżka nad SMH short')
near(h0.VRT.pct,-0.1998,'koszty płaskiego longa');near(h0.NVDA.pnlUsd,2500*0.017962,'USD wg kwoty referencyjnej',1e-2)
near(result('GOOGL').h0.pnlUsd,-0.1998/100*2000,'USD wg mediany 2000',1e-2)
assert.equal(h0.NVDA.day,K[0]);assert.equal(h0.NVDA.knownAt,iso(tK(390)))
assert.equal(result('NVDA').h1,undefined,'h1 czeka na zamknięcie kolejnej sesji')
reconcile(kBook,kEngine,kSource,tK(390,K[3]))
settlePassed(kBook,kEngine)
near(result('NVDA').h1.pct,3.7922);near(result('NVDA').h1.excessPp,1.9960)
near(result('NVDA').h3.pct,9.7802);near(result('NVDA').h3.excessPp,11.9760)
near(result('MU').h1.pct,2.2861,'short: pożyczka za 2 dni');near(result('MU').h1.excessPp,4.5045)
near(result('MU').h3.pct,-5.2461,'short: pożyczka za 5 dni');near(result('MU').h3.excessPp,-7.0070,'short stracił, SMH short zarobił')
assert.ok(kBook.passed.items.every(i=>i.done))
const done=JSON.stringify(kBook.passed)
settlePassed(kBook,kEngine)
assert.equal(JSON.stringify(kBook.passed),done,'ponowne rozliczenie niczego nie zmienia')
console.log('K5. Kandydaci: rejestracja z kontrolą i świecą, dedup w sesji, mediana kwot, wyniki h0/h1/h3 i nadwyżka nad SMH (także short) zgodne z ręcznym rachunkiem.')

// K6. Agregat: odpuszczeni kontra zagrani oraz kalibracja pWin odpuszczonych.
const stats=passedStats(kBook,kBook.engine)
assert.deepEqual([stats.unique,stats.registered],[4,5])
assert.equal(stats.passed.h0.n,4);near(stats.passed.h0.meanPct,1.5483,'średnia odpuszczonych h0');near(stats.passed.h0.meanExcessPp,1.2520);assert.equal(stats.passed.h0.winRate,0.5)
near(stats.passed.h1.meanPct,1.4197);assert.equal(stats.passed.h3.n,4)
assert.equal(stats.played.n,2);near(stats.played.h0.meanPct,3.2965,'średnia zagranych h0',2e-3);near(stats.played.realizedMeanPct,3.2965,'zrealizowany wynik zagranych',2e-3)
assert.deepEqual(stats.calibration,{horizon:'h0',n:4,meanP:0.45,winRate:0.5,brier:0.215,brierBase:0.25})
const beforeClose=passedStats(kBook,kBook.engine,iso(tK(390)))
assert.equal(beforeClose.passed.h1,null,'wynik h1 nie był znany o 16:00 pierwszej sesji')
near(beforeClose.passed.h0.meanPct,1.5483)
console.log('K6. Agregaty i Brier odpuszczonych (0,215 wobec 0,25 punktu odniesienia) zgodne z ręcznym rachunkiem; znajomość wyniku zależy od czasu.')

// K7. Kalibracja zagranych transakcji: Brier, punkt odniesienia, oczekiwany vs zrealizowany wynik i koszyki.
const closedOrder=(id,pWin,expectedPct,pnl,knownAt='2026-11-23T20:00:00.000Z',forecast=true)=>({orderId:id,symbol:'MU',side:'long',budgetUsd:1000,
    terms:{type:'market'},...(forecast?{forecast:{pWin,expectedPct,invalidation:'x'}}:{}),exit:{pnl,knownAt,reason:'hold-sessions'}})
const sample={orders:[closedOrder('A',0.7,1.0,20),closedOrder('B',0.6,0.8,-10),closedOrder('C',0.5,0.5,5),closedOrder('D',0.4,0.2,-30),
    closedOrder('E',0.3,-0.1,-5),closedOrder('F',0.9,5,50,undefined,false),closedOrder('G',0.9,5,50,'2026-11-24T20:00:00.000Z')]}
const cal=calibrationOf(sample,'2026-11-23T21:00:00.000Z')
assert.deepEqual(cal,{n:5,winRate:0.4,brier:0.19,brierBase:0.24,meanExpectedPct:0.48,meanRealizedPct:-0.4,
    buckets:[{bucket:'<0.45',n:2,winRate:0},{bucket:'0.45-0.55',n:1,winRate:1},{bucket:'>0.55',n:2,winRate:0.5}]})
assert.equal(calibrationOf(sample,'2026-11-25T00:00:00.000Z').n,6,'późniejsze rozliczenie dopiero po swojej godzinie; zapis bez prognozy pominięty')
assert.equal(calibrationOf({orders:[]}),null)
const edges=calibrationOf({orders:[0.4499,0.45,0.55,0.5501].map((p,i)=>closedOrder('E'+i,p,0,1))})
assert.deepEqual(edges.buckets.map(b=>b.n),[1,2,1])
const fb=feedbackOf({passed:kBook.passed},kBook.engine,'2026-11-30T21:00:00.000Z')
assert.equal(fb.calibration.n,2,'feedback zawiera kalibrację zagranych transakcji z prognozą')
assert.ok(fb.results.every(r=>r.status!=='closed'||r.forecast&&Number.isFinite(r.realizedPct)))
console.log('K7. Kalibracja: Brier 0,19 wobec 0,24, oczekiwany +0,48% a zrealizowany −0,40%, koszyki <0,45 / 0,45–0,55 / >0,55 i granice koszyków.')

// K8. Feedback nie rośnie z liczbą kandydatów: stałe kilka liczb zamiast listy.
const small=JSON.stringify(passedDigest(kBook,kBook.engine))
const crowd={passed:{...kBook.passed,items:[...kBook.passed.items,...Array.from({length:2000},(_,i)=>({...structuredClone(nvda),key:'X'+i,id:['MU','NVDA','AMD'][i%3],
    day:K[i%4],pWin:(i%10)/10,result:structuredClone(nvda.result)}))]}}
const large=JSON.stringify(passedDigest(crowd,kBook.engine))
assert.ok(large.length<=700,'limit pakietu: '+large.length)
assert.ok(Math.abs(large.length-small.length)<40,'rozmiar niezależny od liczby kandydatów: '+small.length+' → '+large.length)
const full=JSON.stringify(feedbackOf(crowd,kBook.engine,'2026-11-30T21:00:00.000Z'))
assert.ok(!full.includes('"items"')&&!full.includes('Za drogo po wzroście'),'w feedbacku nie ma listy kandydatów')
assert.equal(passedDigest({},kBook.engine),undefined)
assert.deepEqual(Object.keys(JSON.parse(large)),['n','settled','meanPct','vsSmhPp','brier'])
console.log('K8. Digest kandydatów dla Sola: '+small.length+' znaków przy 4 kandydatach i '+large.length+' przy 2004 (limit 700).')

// K9. Zapisana powtórka 16–20.11 odtwarza się tak samo (39 decyzji, 16 wykonań, 9819,41 USD).
if(existsSync(join(root,'powtorki/2026-11-16-sol-xhigh-5m/decyzje.json'))) {
    const dir=join(root,'powtorki/2026-11-16-sol-xhigh-5m/odtworzenie/')
    const rd=file=>JSON.parse(readFileSync(file,'utf8').replace(/^﻿/,''))
    const replay=createIntradayEngine({source:rd(dir+'bars.json'),history:rd(dir+'inputs.json').data,
        events:rd(dir+'events.json'),context:rd(join(root,'powtorki/dane/2026-11-16-kontekst-5m.json'))})
    const saved=rd(join(root,'powtorki/2026-11-16-sol-xhigh-5m/decyzje.json')).log
    let state=replay.newState()
    for(const row of saved) {
        const next=replay.apply(state,row.decision)
        next.decisionCount++;next.reported=state.events.length
        replay.advance(next,row.decision.next,row.decision.wake??[])
        state=next
    }
    assert.equal(saved.length,39)
    assert.equal(state.orders.filter(o=>o.entry).length,16)
    near(replay.account(state).equity,9819.41,'kapitał odtworzenia',5e-3)
    assert.ok(state.orders.every(o=>o.forecast===undefined))
    console.log('K9. Odtworzenie 39 zapisanych decyzji: 16 wykonań, kapitał '+replay.account(state).equity.toFixed(2)+' USD.')
}

else console.log('K9 pominięty: brak prywatnego archiwum sesji.')

if(process.argv.includes('--models')) {
    const realCalls=[]
    const real=await modelDecision(engine,book.engine,check,{cwd:tmpdir(),invoke:async(role,prompt,options)=>{
        realCalls.push(role)
        const requested=realCalls.length===1?'Test routingu. Na pierwszym kroku poproś dokładnie o dwie analizy, MU oraz NVDA, po jednym pytaniu o ryzyko wyników.\n':
            role==='sol'?'Test odczytu danych. W notes podaj ticker z potwierdzoną datą i ticker z prognozą. Wybierz tryb watch z next 10:30.\n':''
        const result=await invokeModel(role,requested+prompt,options)
        assert.equal(result.reasoningEffort,role==='sol'?'xhigh':'max')
        return result
    }})
    assert.deepEqual(realCalls,['sol','luna','luna','sol'])
    assert.equal(real.decision.mode,'watch')
    assert.equal(real.decision.research.length,2)
    assert.match(real.decision.notes,/\bMU\b/u)
    assert.match(real.decision.notes,/\bNVDA\b/u)
    console.log('7. Rzeczywiste modele: '+real.decision.notes)
}
