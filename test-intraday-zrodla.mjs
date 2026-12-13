import assert from 'node:assert/strict'
import {registerHooks} from 'node:module'
import {mkdtempSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
const uri=s=>'data:text/javascript;charset=utf-8,'+encodeURIComponent(s)
let sourceMode='outage', snapshots=0
const at=new Date('2026-11-23T16:00:00Z')
const day='2026-11-23', prev='2026-11-20'
const {regularOpen}=await import('./sesje.mjs')
const frame=Date.parse('2026-11-23T14:30:00Z')/1000
let current=+at, backfillPrimary=0, backfillSecondary=0, revision=0, afterRestart=false
Date.now=()=>current
const series=(symbol,stamp=frame,change=0)=>JSON.stringify({chart:{result:[{meta:{symbol},timestamp:[stamp],indicators:{quote:[{open:[99+change],low:[98+change],high:[101+change],close:[100+change],volume:[123]}]}}]}})
globalThis.feedFixture={
  daily:()=>({data:{SPY:{bars:[{date:prev,open:100,close:100}]}},errors:{}}),
  bars:url=>{
    const q=new URL(url), symbol=decodeURIComponent(q.pathname.split('/').at(-1))
    if(q.searchParams.has('period1')) {
      if(q.hostname.startsWith('query2')) {backfillSecondary++;return series(symbol,frame+300,2)}
      backfillPrimary++
    }
    if(afterRestart) throw Error('offline after restart')
    return series(symbol,frame,revision)
  },
  quotes:()=>sourceMode==='outage'?{groups:{},errors:{MU:'simulated company news outage'}}:{groups:{MU:{items:[]}},errors:{}},
  macro:()=>sourceMode==='outage'?{groups:{},errors:{Fed:'simulated macro outage'}}:{groups:{Fed:{items:[]}},errors:{}},
  filing:()=>{if(sourceMode==='outage') throw new Error('simulated SEC outage'); return {rows:[]}},
}
globalThis.fetch=async ()=>{if(sourceMode==='outage') throw new Error('simulated funding outage'); return {ok:true,json:async()=>[{time:current,fundingRate:0.0001}]}}
const realNews=new URL('./intraday-news.mjs',import.meta.url).href
const providers={
 './papier.mjs': 'export const marketData=async()=>globalThis.feedFixture.daily();export const download=async url=>globalThis.feedFixture.bars(url)',
 './odczyt.mjs': 'export const news=async()=>globalThis.feedFixture.quotes();export const marketNews=async()=>globalThis.feedFixture.macro()',
 './zrodla.mjs': 'export const cik={MU:1};export const filings=async()=>globalThis.feedFixture.filing()',
 './intraday-news.mjs':'export {openNewsJournal, normalizeNews} from '+JSON.stringify(realNews)+';export const loadEarningsCalendar=async now=>({observedAt:now.toISOString(),coverage:{missing:[]},events:[]})'
}
registerHooks({resolve(id,ctx,next){if(ctx.parentURL?.endsWith('/intraday-feed.mjs') && Object.hasOwn(providers,id))return {url:uri(providers[id]),shortCircuit:true};return next(id,ctx)}})
const {createLiveFeed}=await import('./intraday-feed.mjs')
const candleDir=mkdtempSync(join(tmpdir(),'papier-test-swiece-'))
const extraSource=()=>({x:Promise.resolve({value:[],errors:{},covered:1}),
  options:Promise.resolve({value:[],errors:sourceMode==='outage'?{author:'brak odczytu'}:{},covered:sourceMode==='outage'?0:1})})
const create=()=>createLiveFeed({closeSession:d=>regularOpen(d)+390*60000,firstDay:prev,
  contextSource:()=>({at:new Date(current).toISOString(),version:++snapshots}),extraSource,candleDir,resumeDay:prev})
const feed=create()
const read=(f,time,gaps=[])=>{current=time;return f.read(new Date(time),[prev,day],prev,gaps)}
const during=await read(feed,+at)
for(const key of ['news','macro','sec','funding','options']) {
  assert.equal(during.health[key].status,'unavailable',key)
  assert.ok(during.errors[key],key)
}
assert.equal(during.health.news.lastSuccessAt,null)
sourceMode='healthy'
revision=10
const gap={day,at:new Date((frame+300)*1000).toISOString(),symbols:['MU']}
const healthy=await read(feed,+at+3600000,[gap])
for(const key of ['news','macro','sec','funding','options']) {
  assert.equal(healthy.health[key].status,'ok',key)
  assert.equal(healthy.errors[key],undefined,key)
  assert.equal(healthy.health[key].lastSuccessAt,new Date(current).toISOString(),key)
}
assert.equal(healthy.healthHistory.news[0].status,'unavailable')
assert.equal(snapshots,2)
assert.equal(healthy.extras.options.length,1)
assert.equal(healthy.extras.x.length,2)
assert.equal(healthy.funding.MU.length,1)
assert.equal(backfillPrimary,1);assert.equal(backfillSecondary,1)
assert.deepEqual(healthy.source.MU.byDay[day].map(x=>x.close),[100,102])
afterRestart=true
const restart=await read(create(),current+60000,[gap])
assert.deepEqual(restart.source.MU.byDay[day].map(x=>x.close),[100,102])
assert.equal(restart.health.quotes.status,'unavailable')
assert.equal(backfillSecondary,1)
console.log('Awarie newsów, makro, SEC, opcji i fundingu były widoczne. Po powrocie zapisano ostatni udany odczyt. Raport odczytano ponownie.')
console.log('Drugi serwer uzupełnił pominiętą świecę po niepełnej odpowiedzi HTTP 200. Po restarcie offline zachowano obie pierwotne ceny.')
