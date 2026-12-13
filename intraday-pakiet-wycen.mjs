import { calculateValuation, valuationForModel } from './intraday-wyceny.mjs'
import { traded } from './intraday-feed.mjs'
import { companies } from './obserwacja.mjs'
import { regularOpen, regularClose, seoulClose, seoulOpen } from './sesje.mjs'
import { sandiskSplit } from './splity.mjs'

export const valuationSymbols = [...new Set([...traded,...Object.keys(companies)])]
export const valuationObservers = valuationSymbols.filter(symbol=>!traded.includes(symbol))
const fiveMinutes=300_000, dayMs=86_400_000

export function valuationPacket({history={},source={},consensusHistory={},asOf,day,seen,usClose=regularClose}) {
    const cutoff=typeof asOf==='string'?Date.parse(asOf):+asOf
    if (!Number.isFinite(cutoff)) throw Error('Wycena wymaga daty odcięcia.')
    const valuations={}, valuationRefs=[]
    for (const symbol of valuationSymbols) {
        const korean=valuationObservers.includes(symbol)
        const daily=history[symbol]
        const close=korean?seoulClose:usClose, open=korean?seoulOpen:regularOpen
        const sourceCurrency=daily?.currency
        const currency=korean?'KRW':'USD'
        const splits=(daily?.splits??[]).filter(s=>Number.isFinite(s.factor) && s.factor>0 && s.factor!==1)
        const futureSplit=splits.some(s=>open(s.date)>cutoff)
        const effective=splits.filter(s=>open(s.date)<=cutoff).sort((a,b)=>a.date.localeCompare(b.date))
        const lastSplit=effective.at(-1)
        const priceBasis=lastSplit?.date===sandiskSplit.date && symbol==='SNDK' && lastSplit.factor===sandiskSplit.factor ?
            'SNDK-2026-11-20-post-8to1' : lastSplit ? symbol+'-after-'+lastSplit.date : null
        const points=[]
        // Daily bars are on the same audited split basis; never re-use a back-adjusted feed before its split.
        if (!futureSplit && sourceCurrency===currency) for (const bar of daily?.bars??[]) {
            if (typeof bar.date!=='string') continue
            const at=close(bar.date)
            if (at<=cutoff && at>=cutoff-104*dayMs && bar.close>0) points.push({
                at,price:bar.close,currency,basis:priceBasis,source:daily.source,kind:'close'})
        }
        const candles=source[symbol]
        // Use timestamps, not the position in an array: a missing five-minute candle leaves a real gap.
        if (!korean && !futureSplit && (!sourceCurrency || sourceCurrency===currency)) {
            for (const [session,bars] of Object.entries(candles?.byDay??{})) {
                if (day && session>day || lastSplit && session<lastSplit.date) continue
                const sessionOpen=open(session)
                const end=Math.min(cutoff,close(session),day===session && Number.isInteger(seen)?sessionOpen+seen*fiveMinutes:Infinity)
                for (const bar of bars) {
                    if (bar?.at>=sessionOpen && bar.at+fiveMinutes<=end && bar.at>=cutoff-104*dayMs && bar.close>0) {
                        points.push({at:bar.at+fiveMinutes,price:bar.close,currency,basis:priceBasis,
                            source:candles.source??'Yahoo Finance · 5 min',kind:'5m-close'})
                    }
                }
            }
        }
        points.sort((a,b)=>a.at-b.at)
        const visible=rows=>(rows??[]).filter(row=>row.symbol===symbol && Date.parse(row.observedAt)<=cutoff)
            .sort((a,b)=>Date.parse(a.observedAt)-Date.parse(b.observedAt))
        const snapshots=visible(consensusHistory[symbol]?.estimates)
        const recent=snapshots.filter(row=>Date.parse(row.observedAt)>=cutoff-96*dayMs)
        const consensus=snapshots.at(-1), quarterly=visible(consensusHistory[symbol]?.quarters).at(-1)
        const full=calculateValuation({symbol,asOf:cutoff,quote:points.at(-1),prices:points,consensus,
            history:recent.filter(row=>row!==consensus),ntmConsensus:quarterly,splits:effective.map(s=>({...s,at:open(s.date)}))})
        const compact=valuationForModel(full)
        valuations[symbol]={scope:korean?'observation':'trade',...compact,
            ...(consensus?.source?{source:consensus.source}:{}),
            ...(consensus?.basisEvidence?{basisEvidence:consensus.basisEvidence}:{})}
        if ((full.consensus && full.periods.some(p=>p.eps!==null||p.revenue!==null)) || full.forwardPE.ntm.value!=null) {
            valuationRefs.push('valuation:'+symbol)
        }
    }
    return {valuations,valuationRefs}
}

