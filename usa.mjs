// Kolejność jest częścią protokołu powtórek S01–S13.
export const coverage = Object.freeze({
    VRT: ['Zasilanie i chłodzenie centrów danych','SPY'],
    MU: ['HBM, DRAM i NAND','SMH'],
    INTC: ['CPU i produkcja układów','SMH'],
    GOOGL: ['Chmura i TPU','QQQ'],
    NBIS: ['Chmura GPU','QQQ'],
    SNDK: ['NAND i dyski SSD','SMH'],
    MSFT: ['Chmura i nakłady na AI','QQQ'],
    AVGO: ['ASIC i sieci centrów danych','SMH'],
    NVDA: ['GPU i sieci AI','SMH'],
    GEV: ['Energetyka i sieci','SPY'],
    MRVL: ['ASIC i łączność optyczna','SMH'],
    META: ['Platformy i nakłady na AI','QQQ'],
    AMD: ['CPU i akceleratory','SMH'],
})
export const universe = Object.freeze(Object.keys(coverage))
export const focus = Object.freeze(['NVDA','AMD','AVGO','MRVL','MU','SNDK','INTC'])
export const research = Object.freeze([...focus,...universe.filter(s=>!focus.includes(s))])
const pp = (x,y) => Number.isFinite(x)&&Number.isFinite(y) ? +(x-y).toFixed(3) : null

// Opis zgodności ruchów. Nie wyznacza kierunku zlecenia.
export function regime(market,changes){
    const benchmarks=['SPY','QQQ','SMH'].map(id=>market[id])
    const valid=changes.filter(Number.isFinite)
    const rising=valid.filter(n=>n>0).length,falling=valid.filter(n=>n<0).length
    const complete=valid.length===focus.length&&benchmarks.every(Number.isFinite)
    const state=!complete?'brak pełnych danych':
        benchmarks.every(n=>n>0)&&rising>valid.length/2?'zgodny wzrost':
        benchmarks.every(n=>n<0)&&falling>valid.length/2?'zgodny spadek':'mieszany'
    return {state,complete,rising,falling,covered:valid.length,benchmarkPct:market}
}

export function dailyBoard(market={}, date) {
    const rows = research.map(symbol=>{
        const [segment,benchmark]=coverage[symbol]
        const stock=market[symbol], ref=market[benchmark]
        const valid=stock?.date===date && !!date && Number.isFinite(stock.day)
        const change=valid ? stock.day*100 : null
        const relative=valid && ref?.date===date && Number.isFinite(ref.day) ? pp(change,ref.day*100) : null
        return {symbol,segment,benchmark,change,relative,volume:valid ? stock.volumeRatio : null}
    })
    const chips=rows.filter(r=>r.benchmark==='SMH' && r.relative!==null)
    const returns=Object.fromEntries(['SPY','QQQ','SMH'].map(id=>{
        const q=market[id]
        return [id,date&&q?.date===date&&Number.isFinite(q.day)?+(100*q.day).toFixed(3):null]
    }))
    return {date,rows,regime:regime(returns,chips.map(x=>x.change)),covered:chips.length,above:chips.filter(r=>r.relative>0).length,total:focus.length}
}

// Porównuj wyłącznie zamknięte świece z tej samej minuty i sesji.
export function sectorContext(engine,state,packet) {
    const byId=Object.fromEntries(packet.stocks.map(x=>[x.id,x]))
    const rows=research.map(symbol=>{
        const [segment,benchmark]=coverage[symbol]
        const bar=engine.closedBars(state,symbol).at(-1)
        const ref=engine.closedBars(state,benchmark).at(-1)
        const aligned=bar && ref && bar.at===ref.at && bar.at+engine.barMs<=state.cursor && state.cursor-bar.at<2*engine.barMs
        const relative=aligned ? pp(byId[symbol]?.now?.movePct,packet.market[benchmark]?.current?.movePct) : null
        return {symbol,segment,benchmark,relativePp:relative}
    })
    const chips=rows.filter(r=>r.benchmark==='SMH' && r.relativePp!==null)
    const anchor=engine.closedBars(state,'SMH').at(-1)?.at
    const returns=Object.fromEntries(['SPY','QQQ','SMH'].map(id=>{
        const tick=engine.closedBars(state,id).at(-1)
        return [id,tick&&tick.at===anchor?packet.market[id]?.current?.movePct??null:null]
    }))
    return {rows,regime:regime(returns,chips.map(x=>byId[x.symbol]?.now?.movePct)),covered:chips.length,aboveSMH:chips.filter(r=>r.relativePp>0).length,total:focus.length}
}
