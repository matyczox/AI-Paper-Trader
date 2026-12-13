import {watchX} from './x.mjs'
import {snapshotObservations} from './opcje.mjs'
import {predictionMarkets} from './zrodla.mjs'
import {watchHyperliquid} from './hiper.mjs'
import {watchSubstack} from './substack.mjs'
import {fedQuery} from './raport.mjs'

export function compactPrediction(row) {
    return {query:row.query,observedAt:row.observedAt,events:(row.events??[]).slice(0,2).map(event=>({
        title:event.title,source:event.source,contracts:(event.contracts??[]).slice(0,3).map(contract=>{
            const {question,endDate,source,implied,bid,ask,liquidity,updatedAt,usable,flags}=contract
            return {question,endDate,source,implied,bid,ask,liquidity,updatedAt,usable,flags}
        })
    }))}
}

// The runner starts these independent public reads in the background.
export function sessionSources(now,report,{onSocial}={}) {
    const social=watchX(now)
    if(onSocial) social.then(onSocial).catch(error=>console.error('Archiwum aktywności X · '+error.message))
    const queries=report?.prediction?.map(row=>row.query).filter(Boolean)??[]
    const predictionQueries=[...new Set(queries.length?queries:[fedQuery(now),'Micron earnings'])].slice(0,4)
    const posts=result=>result.accounts.flatMap(a=>a.posts.slice(0,3).map(p=>({handle:a.handle,url:p.url,
        text:p.text?.slice(0,600),publishedAt:p.publishedAt,tags:p.tags??[],optionObservation:p.optionObservation}))).slice(0,16)
    return {
        x:social.then(r=>({value:posts(r),errors:r.errors,covered:r.accounts.length})),
        options:social.then(r=>({value:snapshotObservations(r).slice(0,24),
            errors:Object.fromEntries(Object.entries(r.errors).filter(([id])=>['thenewmoney_app','jtsla4','lista'].includes(id))),
            covered:r.accounts.filter(a=>['thenewmoney_app','jtsla4'].includes(a.handle)).length})),
        polymarket:Promise.allSettled(predictionQueries.map(q=>predictionMarkets(q,now))).then(results=>({
            value:results.flatMap(r=>r.status==='fulfilled'?[compactPrediction(r.value)]:[]),
            errors:Object.fromEntries(results.flatMap((r,i)=>r.status==='rejected'?[[predictionQueries[i],r.reason.message]]:[])),
            covered:results.filter(r=>r.status==='fulfilled').length})),
        hyperliquid:watchHyperliquid().then(r=>{
            const errors=r.error?{feed:r.error}:{}
            let covered=0
            for(const account of r.accounts) {
                const key=account.label??account.address
                if(!account.address) errors[key]='Brak potwierdzonego adresu portfela'
                else {
                    if(account.coverage?.length) covered++
                    for(const [market,reason] of Object.entries(account.errors??{})) errors[key+' '+market]=reason
                }
            }
            if(!r.accounts.length&&!r.error) errors.lista='Brak obserwowanych portfeli'
            return {value:r,errors,covered}
        }),
        substack:watchSubstack(now,3).then(r=>({value:r.accounts.flatMap(a=>a.posts.slice(0,2).map(p=>({
            handle:a.handle,title:p.title,url:p.url,publishedAt:p.publishedAt}))).slice(0,8),
            errors:r.errors,covered:r.accounts.length})),
    }
}

