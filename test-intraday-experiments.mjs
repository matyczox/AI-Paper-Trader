import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createIntradayEngine } from './intraday-engine.mjs'
import { packOf, reconcile, scheduleDays, storeDecision, viewOf } from './portfel-intraday.mjs'
import { traded } from './intraday-feed.mjs'
import { directionalReturn, borrowFraction } from './kierunek.mjs'
import { regularOpen } from './sesje.mjs'
import { modelDecision, invokeModel } from './intraday-modele.mjs'
import { tmpdir } from 'node:os'

const calendar=scheduleDays('2027-02-02')
const [seedDay,...days]=calendar
const minute=60_000
const at=(day,m)=>regularOpen(day)+m*minute
const baselineHistory=JSON.parse(readFileSync(new URL('powtorki/2026-11-16-sol-xhigh-5m/odtworzenie/inputs.json',import.meta.url),'utf8')).data
const assets=[...traded,'SPY','QQQ','SMH','^VIX','^VXN']
const allQuotes=day=>Array.from({length:78},(_,i)=>({
    at:at(day,i*5),open:i?103:100,high:104,low:i?102:99,close:103,volume:1000
}))
const source=Object.fromEntries(assets.map(id=>[id,{byDay:Object.fromEntries(calendar.map(d=>[d,allQuotes(d)])),splits:{}}]))
for(const id of assets.slice(0,-2)) {
    baselineHistory[id].bars.at(-1).close=100
    baselineHistory[id].bars.push(...calendar.map(date=>({date,open:100,high:104,low:99,close:100,volume:78000})))
}
const engine=createIntradayEngine({live:true,calendar,history:baselineHistory,source})
const output=decision=>({decision,trace:{synthetic:true}})
const settle=(book,day,m,quotes=source,sim=engine)=>reconcile(book,sim,quotes,at(day,m),{archive:()=>{}})
const action=(side='long',id='MU')=>({id,action:side,entry:{type:'limit',price:side==='long'?98:109},
    budgetUsd:1000,stopLoss:side==='long'?90:115,holdSessions:1,expiresAt:'09:35',reason:'Hipotetyczne wejście.',
    pWin:0.5,expectedPct:0.3,invalidation:'Hipotetyczne unieważnienie.'})
function decision(book,day,minute,note,actions=[],sim=engine) {
    const time=at(day,minute)
    const context=packOf(sim,book.engine,time,{errors:{}},book)
    return storeDecision(book,sim,context,output({mode:actions.length?'trade':'watch',next:'next',notes:'Test hipotezy',
        actions,wake:[],...(note?{lesson:note}:{})}),time)
}
function register(book,side,patch,symbol='MU',m=5,sim=engine) {
    return decision(book,seedDay,m,{basedOn:['T001'],finding:'Limit wygasł.',
        change:'Porównaj wariant.',criterion:'ZWrot netto par.',experiment:{scope:{symbol,side,entryType:'limit'},patch}},[],sim)
}
function init(side,sim=engine,quotes=source) {
    const book={engine:sim.newState(),wake:[]}
    decision(book,seedDay,-25,null,[action(side)],sim)
    settle(book,seedDay,5,quotes,sim)
    assert.equal(book.engine.orders[0].status,'expired')
    const invalid=register(book,side,{script:'return bad'},'MU',5,sim)
    assert.equal(invalid.lesson.experiment.status,'invalid')
    const trial=register(book,side,{entryType:'market'},'MU',5,sim)
    assert.equal(trial.lesson.experiment.status,'testing')
    assert.equal(register(book,side,{entryType:'market'},'MU',5,sim).lesson.experiment.status,'duplicate')
    return book
}

for(const side of ['long','short']) {
    let book=init(side)
    const trialId=book.experiments[0].id
    if(side==='long') assert.equal(register(book,side,{entryType:'market'},'MRVL').lesson.experiment.status,'testing')
    const sameSession={...action(side),expiresAt:'09:40'}
    const ineligible=decision(book,seedDay,5,null,[sameSession])
    assert.equal(ineligible.proposedComparisons.length,0)
    settle(book,seedDay,390)

    for(const [i,day] of days.slice(0,30).entries()) {
        settle(book,day,-30)
        const record=decision(book,day,-25,null,[action(side)])
        assert.equal(record.policyVersion,1)
        assert.equal(record.decision.actions[0].entry.type,'limit')
        assert.equal(record.proposedComparisons[0].id,trialId)
        if(i===0) {
            settle(book,day,5)
            assert.equal(book.experiments[0].pairs.length,0)
            assert.equal(book.experiments[0].pending.legs[1].orders[0].status,'open')
            assert.deepEqual(book.experiments[0].pending.legs[1].orders[0].forecast,{pWin:0.5,expectedPct:0.3,invalidation:'Hipotetyczne unieważnienie.'},
                'wariant próby dziedziczy prognozę oryginalnej decyzji')
            assert.equal(book.engine.orders.at(-1).status,'expired')
            const lateSameDay=decision(book,day,5,null,[{...action(side),expiresAt:'09:45'}])
            assert.equal(lateSameDay.proposedComparisons.length,0)
        }
        settle(book,day,390)
        const trial=book.experiments[0]
        assert.equal(trial.pairs.length,i+1)
        assert.equal(trial.pairs.at(-1).base.pnlUsd,0)
        assert.equal(trial.pairs.at(-1).variant.status,'closed')
        const expected=directionalReturn(side,100,103,0.001,0,side==='short'?borrowFraction(day,day):0)*1000
        assert.ok(Math.abs(trial.pairs.at(-1).variant.pnlUsd-expected)<1e-9)
        assert.equal(trial.status,i<29?'testing':side==='long'?'promoted':'rejected')
        if(i===14) book=JSON.parse(JSON.stringify(book))
    }
    const day=days[30]
    settle(book,day,-30)
    const next=decision(book,day,-25,null,[action(side)])
    const recentView=viewOf(book,engine,'test',at(day,-25))
    assert.equal(recentView.experiments.trials.find(trial=>trial.id===trialId).pairs,30)
    if(side==='long') {
        assert.equal(book.experiments[1].status,'superseded')
        assert.equal(next.policyVersion,2)
        assert.deepEqual(next.appliedPolicies,[{id:trialId,symbol:'MU'}])
        assert.equal(next.suggestedActions[0].entry.type,'limit')
        assert.equal(next.decision.actions[0].entry.type,'market')
        settle(book,day,5)
        assert.equal(book.engine.orders.at(-1).terms.type,'market')
        assert.equal(book.engine.orders.at(-1).status,'open')
        assert.equal(book.engine.orders.at(-1).entry.price,100)
        console.log('30 par long: wersja 2 wdrożona, nowe zlecenie rynkowe wykonane, równoległa próba do starej wersji zamknięta.')
    } else {
        assert.equal(next.policyVersion,1)
        assert.equal(next.decision.actions[0].entry.type,'limit')
        settle(book,day,5)
        assert.equal(book.engine.orders.at(-1).status,'expired')
        console.log('30 par short: zmiana odrzucona po obciążeniu kosztami, bieżąca wersja zachowana.')
    }
}

const incomplete=init('long')
const missingDay=days[0]
settle(incomplete,missingDay,-30)
decision(incomplete,missingDay,-25,null,[action()])
const partial={...source,MU:{...source.MU,byDay:{...source.MU.byDay,[missingDay]:source.MU.byDay[missingDay].filter((_row,i)=>i!==1)}}}
const partialEngine=createIntradayEngine({live:true,calendar,history:baselineHistory,source:partial})
settle(incomplete,missingDay,390,partial,partialEngine)
assert.equal(incomplete.experiments[0].discarded.length,0)
assert.ok(incomplete.experiments[0].pending)
settle(incomplete,days[1],-30,partial,partialEngine)
assert.equal(incomplete.experiments[0].discarded.length,1)
assert.equal(incomplete.experiments[0].pairs.length,0)
assert.equal(incomplete.experiments[0].pending,null)
console.log('Test jakości danych: przy brakującej świecy obie nogi wyłączone z wyniku, a brak zapisany osobno.')

function markScenario(pathOf) {
    const byDay = { ...source.MU.byDay }
    for (const [i, day] of days.slice(0,30).entries()) {
        const path = pathOf(i)
        byDay[day] = allQuotes(day).map((row, index) => {
            const open = index ? path[Math.min(index-1,path.length-1)] : 100
            const close = path[Math.min(index,path.length-1)]
            return {...row,open,close,high:Math.max(open,close),low:Math.min(open,close)}
        })
    }
    const quotes = {...source,MU:{...source.MU,byDay}}
    const sim = createIntradayEngine({live:true,calendar,history:baselineHistory,source:quotes})
    const book = init('long',sim,quotes)
    settle(book,seedDay,390,quotes,sim)
    for (const day of days.slice(0,30)) {
        settle(book,day,-30,quotes,sim)
        decision(book,day,-25,null,[{...action(),stopLoss:50}],sim)
        settle(book,day,390,quotes,sim)
    }
    assert.equal(book.experiments[0].pairs.length,30)
    assert.equal(book.experiments[0].status,'rejected')
    assert.equal(book.policies?.length??0,0)
    return book.experiments[0].result
}

const dip = markScenario(()=>[100,70,105])
assert.equal(dip.baseDrawdownBps,0)
assert.equal(dip.variantRealizedDrawdownBps,0)
assert.ok(dip.variantPnlUsd>0)
assert.equal(dip.variantDrawdownBps,3013.99)
assert.equal(dip.variantPairDrawdownBps,dip.variantDrawdownBps)
console.log('Ścieżka 100 → 70 → 105: 30 wygranych, obsunięcie ' + dip.variantDrawdownBps + ' pb i brak awansu.')

const combined = markScenario(i=>i===0?[101,100.65]:i===1?[99.8,103]:[103])
assert.equal(combined.variantRealizedDrawdownBps,0)
assert.ok(combined.variantPairDrawdownBps<50)
assert.ok(combined.variantDrawdownBps>50)
console.log('Obsunięcie przez granicę par: ' + combined.variantDrawdownBps + ' pb; najgorsza pojedyncza para: ' +
    combined.variantPairDrawdownBps + ' pb.')

const legacy = init('long')
settle(legacy,seedDay,390)
for (const day of days.slice(0,2)) {
    settle(legacy,day,-30)
    decision(legacy,day,-25,null,[action()])
    settle(legacy,day,day===days[0]?390:5)
}
const legacyTrial=legacy.experiments[0]
delete legacyTrial.protocol.version
delete legacyTrial.protocol.drawdownBasis
delete legacyTrial.pairs[0].base.path
delete legacyTrial.pairs[0].variant.path
delete legacyTrial.pending.paths
settle(legacy,days[1],390)
assert.equal(legacyTrial.protocol.version,2)
assert.equal(legacyTrial.pairs.length,0)
assert.equal(legacyTrial.pending,null)
assert.equal(legacyTrial.legacyEvidence.pairs.length,1)
assert.equal(legacyTrial.legacyEvidence.pending.legs[1].orders[0].status,'open')
assert.equal(legacyTrial.status,'testing')
settle(legacy,days[2],-30)
decision(legacy,days[2],-25,null,[action()])
settle(legacy,days[2],390)
assert.equal(legacyTrial.pairs.length,1)
assert.ok(legacyTrial.pairs[0].variant.path.length>1)
console.log('Starsze próbki i częściowo przetworzona para zachowane w archiwum dowodów. Nowa próba zebrała pełną ścieżkę.')

if(process.argv.includes('--model')) {
    const book={engine:engine.newState(),wake:[]}
    decision(book,seedDay,-25,null,[action()])
    settle(book,seedDay,5)
    const now=at(seedDay,5)
    const input=packOf(engine,book.engine,now,{errors:{}},book)
    const response=await modelDecision(engine,book.engine,input,{cwd:tmpdir(),invoke:async(role,prompt,options)=>{
        assert.equal(role,'sol')
        const test='Kontrolowany test formatu. Wybierz obserwację do 10:00 ET. Na podstawie wyniku T001 zgłoś eksperyment w lesson.experiment dla MU, long i limit; wariant market. Zamykanie ani otwieranie pozycji nie jest częścią tej próby.\n'
        const reply=await invokeModel(role,test+prompt,options)
        assert.equal(reply.reasoningEffort,'xhigh')
        return reply
    }})
    let record
    try {record=storeDecision(book,engine,input,response,now)} catch(error) {
        throw new Error(error.message+' · evidence '+JSON.stringify(response.decision.evidence),{cause:error})
    }
    assert.equal(record.lesson.experiment?.status,'testing',JSON.stringify(record.lesson))
    assert.equal(book.experiments[0].spec.patch.entryType,'market')
    console.log('Sol xhigh zwrócił zgodne zgłoszenie i runner zarejestrował próbę w testowej księdze.')
}
