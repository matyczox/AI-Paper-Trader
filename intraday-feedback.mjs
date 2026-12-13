import { passedDigest } from './intraday-kandydaci.mjs'

const buckets = [['<0.45',p=>p<0.45],['0.45-0.55',p=>p>=0.45&&p<=0.55],['>0.55',p=>p>0.55]]
const mean = rows => rows.reduce((n,x)=>n+x,0)/rows.length
const round = (x,d=3) => Number(x.toFixed(d))

function resolvedOrders(state, at) {
    return state.orders.flatMap(order => {
        const time = order.exit?.knownAt ?? order.expiry?.at
        if (!time || Date.parse(time) > Date.parse(at)) return []
        const common = {id:order.orderId, symbol:order.symbol, side:order.side, entry:order.terms, at:time}
        if (order.exit) return [{...common, status:'closed', reason:order.exit.reason,
            stopLoss:order.stopLoss, pnlUsd:Number(order.exit.pnl.toFixed(2)),
            ...(order.forecast?{forecast:{pWin:order.forecast.pWin,expectedPct:order.forecast.expectedPct},
                realizedPct:round(order.exit.pnl/order.budgetUsd*100,2)}:{})}]
        const market = order.entryReview
        const direction = order.side === 'long' ? 1 : -1
        const move = market && Date.parse(market.knownAt) <= Date.parse(time) ?
            {...market, directionalPct:Number((direction*(market.lastClose/market.firstOpen-1)*100).toFixed(2))} : null
        return [{...common, status:'expired', reason:order.expiry.reason, observedPriceMove:move}]
    }).sort((a,b) => a.at.localeCompare(b.at))
}

// Kalibracja prognoz zamkniętych transakcji: wynik Briera pWin, Brier stałej prognozy równej odsetkowi
// zyskownych transakcji (punkt odniesienia), oczekiwany a zrealizowany wynik oraz trzy koszyki pWin.
// Zysk = wynik netto po kosztach > 0. Używa pWin z chwili wejścia. Brak prognoz = null.
export function calibrationOf(state, at=null) {
    const limit = at ? Date.parse(at) : Infinity
    const rows = (state?.orders??[]).filter(o=>o.exit&&o.forecast&&Date.parse(o.exit.knownAt)<=limit).map(o=>({
        p:o.forecast.pWin, expected:o.forecast.expectedPct, realized:o.exit.pnl/o.budgetUsd*100, win:o.exit.pnl>0?1:0}))
    if (!rows.length) return null
    const rate = mean(rows.map(r=>r.win))
    return {n:rows.length, winRate:round(rate), brier:round(mean(rows.map(r=>(r.p-r.win)**2)),4),
        brierBase:round(rate*(1-rate),4), meanExpectedPct:round(mean(rows.map(r=>r.expected)),2),
        meanRealizedPct:round(mean(rows.map(r=>r.realized)),2),
        buckets:buckets.map(([label,test])=>{
            const group = rows.filter(r=>test(r.p))
            return {bucket:label, n:group.length, winRate:group.length?round(mean(group.map(r=>r.win))):null}
        })}
}

export function feedbackOf(book, state, at) {
    const results = resolvedOrders(state, at)
    return {results:results.slice(-12), hypotheses:(book.hypotheses??[])
        .filter(row => Date.parse(row.recordedAt) <= Date.parse(at)).slice(-8),
        calibration:calibrationOf(state,at)??undefined, passed:passedDigest(book,state,at)}
}

export function recordLesson(book, input, lesson, recordedAt, decisionNumber) {
    if (lesson == null) return {status:'none'}
    const rejected = {status:'rejected', reason:'Wymagane są wyniki z pakietu, wniosek, zmiana do sprawdzenia i mierzalne kryterium.'}
    if (typeof lesson !== 'object' || !Array.isArray(lesson.basedOn) || !lesson.basedOn.length ||
        lesson.basedOn.length > 5 || !lesson.basedOn.every(id => input.feedback?.results.some(row => row.id === id))) return rejected
    const {finding, change, criterion} = lesson
    if (![finding,change,criterion].every(value => typeof value === 'string' && value.trim().length && value.length <= 500)) return rejected
    const basedOn = [...new Set(lesson.basedOn)]
    const hypothesis = {id:'H'+String(decisionNumber).padStart(3,'0'), recordedAt, basedOn,
        finding:finding.trim(), change:change.trim(), criterion:criterion.trim()}
    book.hypotheses??=[]
    if (lesson.experiment==null && book.hypotheses.some(row => row.change === hypothesis.change && row.criterion === hypothesis.criterion))
        return {status:'duplicate'}
    book.hypotheses.push(hypothesis)
    return {status:'saved', id:hypothesis.id}
}
