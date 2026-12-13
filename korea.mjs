import {seoulClose,seoulCutoff} from './sesje.mjs'
export const koreaNames=Object.freeze({'^KS11':'KOSPI','005930.KS':'Samsung Electronics','000660.KS':'SK hynix'})
export const koreaSymbols=Object.freeze(Object.keys(koreaNames))
const oneHour=3600000
const valid=x=>Number.isFinite(x)&&x>0

// Do porównania potrzebne są te same dwie sesje. Przerwa na KRX nie jest zerowym zwrotem.
export function koreaContext(history,at,metrics=()=>({}),through=seoulCutoff(new Date(at))){
    const entries=koreaSymbols.map(symbol=>{
        const item=history[symbol]
        const rows=(item?.bars??[]).filter(b=>b.date<=through&&seoulClose(b.date)+oneHour<=at&&valid(b.close))
        const b=rows.at(-1),a=rows.at(-2)
        if(!a||!b||a.date>=b.date||at-seoulClose(b.date)>96*oneHour||
            (item?.observedAt&&Date.parse(item.observedAt)>at))return null
        return {...metrics(rows),symbol,name:koreaNames[symbol],date:b.date,previous:a.date,close:b.close,
            dayPct:+((b.close/a.close-1)*100).toFixed(3)}
    })
    const index=entries[0]
    return Object.fromEntries(entries.filter(Boolean).map(x=>{
        const sync=index&&x.date===index.date&&x.previous===index.previous
        return [x.name,{...x,vsKospiPp:x===index||!sync?null:+(x.dayPct-index.dayPct).toFixed(3)}]
    }))
}

export function koreaDisplay(market={},readAt){
    const history=Object.fromEntries(koreaSymbols.map(s=>[s,{bars:(market[s]?.series??[]).map(([date,close])=>({date,close}))}]))
    const timestamp=Date.parse(readAt)
    if(!Number.isFinite(timestamp))return null
    return {readAt,rows:Object.values(koreaContext(history,timestamp))}
}
