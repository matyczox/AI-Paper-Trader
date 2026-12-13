import assert from 'node:assert/strict'
import {createIntradayEngine} from './intraday-engine.mjs'
import {modelDecision} from './intraday-modele.mjs'
import {traded} from './intraday-feed.mjs'
import {closeSession,packOf,reconcile,scheduleDays,storeDecision} from './portfel-intraday.mjs'
import {regularOpen,nextDay,isWeekday} from './sesje.mjs'

const d='2026-11-23', d2='2026-11-24', min=60_000, bar=5*min
const ts=(n,day=d)=>regularOpen(day)+n*min
const iso=x=>new Date(x).toISOString()
const labels=t=>new Intl.DateTimeFormat('en-GB',{timeZone:'America/New_York',hour12:false,hour:'2-digit',minute:'2-digit'}).format(new Date(t))
const cal=scheduleDays('2027-03-19')
const assets=[...traded,'SPY','SMH','QQQ','^VIX','^VXN']
const prior=[]
for(let x='2026-10-01';x<d;x=nextDay(x)) if(isWeekday(x)) prior.push(x)
const hist=Object.fromEntries([...assets,'^KS11','005930.KS','000660.KS'].map(symbol=>[symbol,{bars:prior.map(date=>({date,open:100,high:100,low:100,close:100,volume:1000}))}]))
const candles=(day)=>Array.from({length:(closeSession(day)-ts(0,day))/bar},(_,i)=>{
  const price=i<8?100:120
  return {at:ts(5*i,day),open:price,high:price,low:price,close:price,volume:1000}
})
const source=Object.fromEntries(assets.map(symbol=>[symbol,{byDay:{[d]:candles(d),[d2]:candles(d2)}}]))
const make=(quotes=source,events=[])=>createIntradayEngine({live:true,calendar:cal,source:quotes,history:hist,events,sessionClose:closeSession})
const bookFor=engine=>({engine:engine.newState(),wake:[]})
const take=(id)=>({id,action:'long',budgetUsd:1000,reason:'synthetic',entry:{type:'market'},holdSessions:1,pWin:.5,expectedPct:1,invalidation:'test'})
const decide=(book,eng,time,sub,decision)=>storeDecision(book,eng,packOf(eng,book.engine,time,{errors:{}},book),{decision,trace:{synthetic:true}},sub)
const base={mode:'trade',next:'next',notes:'test',wake:[]}

{
  const eng=make(), book=bookFor(eng)
  reconcile(book,eng,source,ts(30))
  const rec=decide(book,eng,ts(30),ts(37),{...base,actions:[take('NVDA')],passed:[{id:'MU',side:'long',pWin:.5,reason:'test'}]})
  reconcile(book,eng,source,closeSession(d))
  const pick=book.passed.items[0], trade=book.engine.orders[0]
  const obs={packet:labels(rec.at),saved:labels(rec.submittedAt),passedEntry:labels(eng.bars.MU[d][pick.entryIndex].at),playedEntry:labels(trade.entry.bar),passedPrice:eng.bars.MU[d][pick.entryIndex].open,playedPrice:trade.entry.price,passedNetPct:pick.result.h0.pct,playedNetPct:+(100*trade.exit.pnl/trade.budgetUsd).toFixed(4)}
  assert.equal(obs.passedEntry,'10:10');assert.equal(obs.playedEntry,'10:10')
  assert.equal(obs.passedPrice,obs.playedPrice);assert.equal(obs.passedNetPct,obs.playedNetPct)
  console.log('LATENCY',JSON.stringify(obs))
}

{
  const fresh=ts(-20), news={id:'X1',at:iso(fresh),accessibleAt:iso(fresh),ids:['MU'],url:'https://example.com/1',text:'synthetic event'}
  const eng=make(source,[news]), book=bookFor(eng)
  decide(book,eng,ts(-30),ts(-28),{...base,next:'09:15',actions:[take('MU')],wake:['news']})
  const observations=[]
  for(const minutes of [-15,4,5]) {
    const now=ts(minutes)
    reconcile(book,eng,source,now)
    observations.push({et:labels(now),reviewPending:book.reviewPending,queue:!!book.queue,orders:book.engine.orders.map(o=>[o.symbol,o.status,o.entry&&labels(o.entry.bar)])})
  }
  assert.ok(observations[0].reviewPending);assert.equal(observations[0].queue,false)
  assert.equal(observations[0].orders[0][1],'pending');assert.equal(observations[1].orders[0][1],'pending')
  assert.equal(observations[2].orders[0][2],'09:30')
  console.log('PREMARKET',JSON.stringify(observations))
}

{
  const qs=structuredClone(source)
  qs.SPY.byDay[d].splice(6,1)
  const eng=make(qs), book=bookFor(eng)
  const previous=reconcile(book,eng,qs,closeSession(d))
  const today=reconcile(book,eng,qs,closeSession(d2))
  assert.equal(previous,null);assert.equal(today,null);assert.equal(book.engine.seen,78)
  assert.equal(eng.currentDay(book.engine),d2);assert.ok(book.dataGaps[0].skippedBenchmark);assert.deepEqual(book.dataGaps[0].symbols,['SPY'])
  console.log('UNRESOLVED_GAP',JSON.stringify({gap:book.dataGaps[0],followingSession:today,sessionWithAllBars:d2,dayOfLedger:eng.currentDay(book.engine),equity:eng.account(book.engine).equity,closedDays:book.engine.daily.length}))
}


{
  const missing=structuredClone(source)
  missing.MU.byDay[d].splice(6,1)
  let engine=make(missing), book=bookFor(engine)
  decide(book,engine,ts(-30),ts(-28),{...base,actions:[{...take('MU'),holdSessions:2}]})
  assert.deepEqual(reconcile(book,engine,missing,closeSession(d2)),{day:d,at:iso(ts(30)),symbols:['MU']})
  assert.equal(book.engine.orders[0].status,'open')
  book=JSON.parse(JSON.stringify(book))
  engine=make()
  assert.equal(reconcile(book,engine,source,closeSession(d2)),null)
  assert.ok(book.dataGaps[0].recoveredAt)
  assert.equal(book.engine.orders[0].status,'closed')
  assert.equal(book.engine.orders.length,1)
  console.log('Uzupełnienie świecy otwartej pozycji po restarcie · jedna realizacja, dwa rozliczone dni.')
}
{
  const engine=make(), book=bookFor(engine)
  const decision={...base,actions:[take('MU')]}
  book.queue={effectiveAt:ts(0),decision,decisionNumber:1}
  reconcile(book,engine,source,ts(-20))
  assert.equal(book.queue,null)
  assert.equal(book.engine.orders[0].status,'pending')
  decide(book,engine,ts(-20),ts(-19),{mode:'done',next:'next',wake:[],pending:'cancel',actions:[],notes:'news'})
  reconcile(book,engine,source,ts(10))
  assert.ok(!book.engine.orders[0].entry)
  assert.equal(book.engine.orders[0].status,'cancelled')
  console.log('Starsza kolejka skutecznie anulowana przed otwarciem.')
}
{
  const engine=make(), book=bookFor(engine)
  const inputAt=ts(35)
  reconcile(book,engine,source,inputAt)
  const extras={x:[{at:iso(inputAt-min),value:[{id:'known'}]},{at:iso(inputAt+min),value:[{id:'future'}]}]}
  const healthHistory={x:[{status:'ok',checkedAt:iso(inputAt-min)},{status:'unavailable',checkedAt:iso(inputAt+min),detail:'future outage'}]}
  const packet=packOf(engine,book.engine,inputAt,{errors:{x:'future outage'},extras,healthHistory},book)
  assert.equal(packet.sourceHealth.x.status,'ok')
  assert.deepEqual(packet.sourceErrors,{})
  assert.deepEqual(packet.supplemental.sources.social,[{id:'known'}])
  assert.ok(packet.sourceRefs.includes('x'))
  console.log('Źródła i statusy po godzinie decyzji wykluczone z jej pakietu.')
  assert.ok(!packet.evidenceIds.includes('earnings'))
  assert.ok(packet.evidenceIds.includes('x'))
  const proposed={mode:'watch',next:'next',notes:'test',wake:[],actions:[],evidence:['earnings','x']}
  const replies=[proposed,{evidence:['x']}]
  const answer=await modelDecision(engine,book.engine,packet,{invoke:async(role,prompt)=>{
    assert.equal(role,'sol')
    if(replies.length===1) assert.ok(prompt.includes('Popraw tylko listę dowodów'))
    return {reply:replies.shift(),thread:'sol-test'}
  }})
  const record=storeDecision(book,engine,packet,answer,inputAt+min)
  assert.deepEqual(record.decision.evidence,['x'])
  assert.deepEqual(record.trace.evidenceCorrection.submitted,['earnings','x'])
  assert.equal(book.engine.orders.length,0)
  console.log('Sol skorygował niedostępne źródło bez zmiany planu. Obie odpowiedzi pozostawiły ślad w księdze.')
}
