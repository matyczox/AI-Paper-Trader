import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { nasdaqEstimates, naverEstimates, openConsensusJournal, verifySandisk } from './intraday-konsensus.mjs'
import { valuationPacket } from './intraday-pakiet-wycen.mjs'
import { regularClose, regularOpen } from './sesje.mjs'

const t0=Date.parse('2026-11-23T15:00Z'),minute=60000
let now=t0, fail=false, calls=0
const date=()=>new Date(now).toISOString()
const sample=(symbol,eps=10)=>({symbol,source:'Yahoo',currency:'USD',mode:'adj',observedAt:date(),
    periods:[{period:'Current Year (2027)',annual:true,current:eps,revenueAvg:500,revenueCurrency:'USD'}]})
const loader=async symbol=>{calls++
    if(fail)throw Error('offline')
    const quote=sample(symbol)
    const q=nasdaqEstimates(symbol,{symbol,quarterlyForecast:{rows:['Feb 2027','May 2027','Aug 2027','Nov 2027']
        .map(fiscalEnd=>({fiscalEnd,consensusEPSForecast:2.5,noOfEstimates:4}))}},date())
    now+=minute
    return {estimates:quote,quarters:q,errors:{}}}
const directory=mkdtempSync(join(tmpdir(),'wyceny-test-'))
const journal=openConsensusJournal({directory,symbols:['MU'],clock:()=>now,loader})
const p=journal.refresh(new Date(now))
assert.equal(journal.refresh(new Date(now)),p)
const sync=await p
assert.equal(sync.covered,1)
assert.equal(calls,1)
const cut=now
const base={history:{MU:{currency:'USD',source:'daily',bars:[{date:'2026-11-20',close:90},{date:'2026-11-23',close:108}]}},
    source:{MU:{byDay:{'2026-11-23':[{at:regularOpen('2026-11-23'),close:100},{at:t0,close:110}]}}},
    consensusHistory:journal.histories(),day:'2026-11-23',seen:7}
assert(!valuationPacket({...base,asOf:cut-1}).valuationRefs.includes('valuation:MU'))
let v=valuationPacket({...base,asOf:cut})
assert.equal(v.valuations.MU.fy1.pe,10)
assert.equal(v.valuations.MU.ntm.pe,10)
assert.equal(v.valuations.MU.price,100)
assert.equal(v.valuations.MU.fy1.revenue,500)
assert(!v.valuationRefs.includes('valuation:VRT'))
assert.equal(Object.keys(v.valuations).length,15)
assert.equal(valuationPacket({...base,asOf:t0+6*minute,seen:6}).valuations.MU.price,100)
assert.equal(valuationPacket({...base,asOf:t0+6*minute,seen:7}).valuations.MU.price,110)
assert.equal((await journal.refresh(new Date(now))).requested,0)
const resumed=openConsensusJournal({directory,symbols:['MU'],clock:()=>now,loader})
assert.equal(resumed.histories().MU.estimates[0].observedAt,new Date(cut).toISOString())
assert.equal((await resumed.refresh(new Date(now))).requested,0)
now+=4*60*minute+1
fail=true
assert.equal((await resumed.refresh(new Date(now))).covered,1)
assert.equal(resumed.histories().MU.estimates.length,1)
assert.equal((await resumed.refresh(new Date(now))).requested,0)
now+=30*minute+1
fail=false
assert.equal((await resumed.refresh(new Date(now))).requested,1)
assert.equal(readdirSync(join(directory,'portfel-5m','konsensus')).length,2)

const raw={itemCode:'000660',financePeriodType:'annual',financeInfo:{itemCode:'000660',
    trTitleList:[{key:'202512',isConsensus:'N'},{key:'202612',isConsensus:'Y'}],
    rowList:[{title:'EPS',columns:{202512:{value:'2'},202612:{value:'1,100'}}},{title:'매출액',columns:{202612:{value:'1,200'}}}]}}
const kr=naverEstimates('000660.KS',raw,date())
assert.equal(kr.periods.length,1)
assert.equal(kr.periods[0].revenueAvg,120_000_000_000)
assert.equal(kr.periods[0].current,1100)
assert.throws(()=>naverEstimates('005930.KS',raw,date()))
assert.throws(()=>nasdaqEstimates('MU',{symbol:'ABC'},date()))
const prim={...sample('SNDK'),mode:'skorygowany EPS',basisWarning:'8:1',periods:[['Current Qtr. (Dec 2026)',false,7.14],
    ['Next Qtr. (Mar 2027)',false,7.19],['Current Year (2027)',true,28.47],['Next Year (2028)',true,35.9]]
        .map(([period,annual,current])=>({period,annual,current}))}
const sec={symbol:'SNDK',source:'Nasdaq',periods:[['2026-12',false,56.12],['2027-03',false,57.93],['2027-06',true,226.01],['2028-06',true,284.86]]
    .map(([endMonth,annual,current])=>({endMonth,annual,current}))}
const inconsistent=structuredClone(sec);inconsistent.periods[3].current=35.9
verifySandisk(structuredClone(prim),inconsistent)
assert(!inconsistent.basis)
verifySandisk(prim,sec)
assert(prim.basis && !sec.basis && sec.basisWarning)
const before=structuredClone(prim)
before.observedAt=isoTime('2026-11-28')
before.periods[2].current=26
prim.observedAt=isoTime('2026-12-05')
const after=valuationPacket({asOf:Date.parse(prim.observedAt),history:{SNDK:{currency:'USD',source:'chart',splits:[{date:'2026-11-20',factor:8}],
    bars:[{date:'2026-11-27',close:75},{date:'2026-12-04',close:79}]}},consensusHistory:{SNDK:{estimates:[before,prim]}}})
assert(Math.abs(after.valuations.SNDK.fy1.revisions[7].eps.pct - (28.47/26-1)*100)<1e-8)
function isoTime(day){return day+'T16:00:00.000Z'}
const beforeSplit=valuationPacket({...base,history:{MU:{...base.history.MU,splits:[{date:'2026-11-24',factor:2}]}},asOf:cut})
assert.equal(beforeSplit.valuations.MU.price,null)
assert(regularClose('2026-11-23')>t0)
console.log('OK · znacznik dostępności, brak przyszłych świec, 15 spółek, dwie miary P/E, restart, awaria i ponowienie, Korea i split')

