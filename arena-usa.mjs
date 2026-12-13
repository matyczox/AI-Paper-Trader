import {focus} from './usa.mjs'
import {regularOpen} from './sesje.mjs'
import {latest} from './opcje-usa.mjs'

export function optionArm(id){
    return ({'usa-flow':'flow','usa-gamma':'gamma','usa-razem':'both','usa-regula':'rule'})[id] ?? 'base'
}
export function armData(arm,records,at){
    if(arm==='base') return []
    return latest(records,at).filter(r=>r.fresh&&!r.truncated).map(r=>({
        symbol:r.symbol,receivedAt:r.receivedAt,spotAt:r.spotAt,contracts:r.contracts,sampled:r.sampled,
        gamma:['gamma','both'].includes(arm)?r.levels.slice(0,3):[],
        prints:arm==='gamma'?[]:r.prints.filter(t=>at-t.at<=300000&&t.at<=at).sort((a,b)=>b.premium-a.premium).slice(0,6)
    })).filter(r=>r.gamma.length||r.prints.length)
}

// Kontrola bez modelu. Stałe parametry dotyczą wyłącznie symulacji w osobnym wariancie.
export function ruleDecision(engine,state,input){
    const day=engine.currentDay(state), open=regularOpen(day), end=engine.stamp(day,input.closeEt)
    const next=Math.max(open+300000,Math.ceil(state.cursor/300000)*300000+300000)
    const decision={mode:'watch',notes:'Brak kwalifikującej się obserwacji.',actions:[],wake:[],evidence:[],
        next:next<end?engine.time(next):'next'}
    const output={decision,trace:{rule:'usa-regula-v1'}}
    if(state.cursor<open||state.cursor>=end-600000||input.active.length||input.account.free<500) return output
    const candidates=input.optionsUSA.filter(r=>focus.includes(r.symbol)&&input.usSector.rows.some(
        x=>x.symbol===r.symbol&&x.relativePp>0)).flatMap(r=>r.prints.filter(p=>p.side==='ask'&&p.type==='call')
        .map(p=>({id:r.symbol,premium:p.premium}))).sort((a,b)=>b.premium-a.premium||a.id.localeCompare(b.id))
    const id=candidates[0]?.id
    if(!id) return output
    decision.mode='trade'
    decision.notes='Próba kontrolna. Call przy ask i dodatnia różnica względem SMH.'
    decision.evidence=['optionsUSA:'+id,'price','indices']
    decision.actions=[{id,action:'long',budgetUsd:500,entry:{type:'market'},holdSessions:1,expiresAt:'close',
        pWin:0.5,expectedPct:0,invalidation:'Koniec regularnej sesji',reason:decision.notes,newsIds:[]}]
    return output
}
