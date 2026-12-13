// Deterministyczne sztuczne ceny. Bez archiwum i połączenia z siecią.
import {universe} from './usa.mjs'
import {isUsSession, nextDay} from './sesje.mjs'
export function syntheticHistory(){
    const bars=[]
    for(let date='2025-09-01';date<'2026-11-23';date=nextDay(date)){
        if(!isUsSession(date)) continue
        const close=100+Math.sin(bars.length/8)
        bars.push({date,open:100,high:102,low:98,close,volume:78000})
    }
    return Object.fromEntries([...universe,'SPY','QQQ','SMH','^KS11','005930.KS','000660.KS']
        .map(id=>[id,{bars:structuredClone(bars)}]))
}
