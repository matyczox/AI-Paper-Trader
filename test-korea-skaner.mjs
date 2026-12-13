import test from 'node:test'
import assert from 'node:assert/strict'
import {koreaContext,koreaDisplay} from './korea.mjs'
import {seoulClose,regularOpen,regularClose} from './sesje.mjs'
import {contractsFor,tape,review,inSession} from './skaner-usa.mjs'
import {readChain} from './opcje-usa.mjs'
const day='2026-12-11', at=regularOpen(day)+300000
const bars=[{date:'2026-12-10',close:100},{date:day,close:102}]
const history={'^KS11':{bars},'005930.KS':{bars:[bars[0],{date:day,close:105}]},'000660.KS':{bars:[{date:'2026-12-09',close:90},bars[1]]}}
test('Seul: godzina bufora, zgodne sesje, odcięcie danych z przyszłości i starych danych',()=>{
    assert.deepEqual(koreaContext(history,seoulClose(day)+3599999),{})
    const view=koreaContext(history,at)
    assert.equal(view.KOSPI.dayPct,2)
    assert.equal(view['Samsung Electronics'].vsKospiPp,3)
    assert.equal(view['SK hynix'].vsKospiPp,null)
    assert.deepEqual(koreaContext(history,at+5*86400000),{})
    assert.deepEqual(koreaContext({'^KS11':{bars,observedAt:new Date(at+100).toISOString()}},at),{})
    assert.equal(koreaDisplay({'^KS11':{series:bars.map(b=>[b.date,b.close])}},new Date(at).toISOString()).rows[0].name,'KOSPI')
    assert.deepEqual(koreaDisplay({},new Date(at).toISOString()).rows,[])
})
const ticker='O:MU261218C00100000'
const details={ticker,expiration_date:'2026-12-18',contract_type:'call',shares_per_contract:100,strike_price:100}
const row={details,day:{volume:10},underlying_asset:{price:100,last_updated:at*1e6},open_interest:500,greeks:{gamma:.02}}
test('Skaner: tylko regularna sesja USA, progi, powtórzenia, brak wycieku klucza',async()=>{
    assert.ok(inSession(at))
    assert.ok(!inSession(regularClose(day)))
    assert.ok(!inSession(regularOpen('2026-12-25')))
    const mock=async()=>({ok:true,json:async()=>({results:[row]})})
    const chain=await readChain('MU','fixture',mock,()=>at)
    assert.equal(chain.byExpiry[0].levels[0].gross,100000)
    assert.equal(contractsFor({rows:Array(155).fill(row)}).length,120)
    const feed=tape(contractsFor(chain))
    feed.accept({ev:'Q',sym:ticker,t:at-200,ap:5,bp:4.9},at)
    const trade={ev:'T',sym:ticker,t:at-100,p:5,s:250,q:2}
    assert.equal(feed.accept({...trade,q:1,s:10},at),undefined)
    assert.equal(feed.accept(trade,at).side,'ask')
    assert.equal(feed.accept(trade,at),undefined)
    feed.accept({...trade,q:3},at)
    const batch=feed.drain(at),r=review(chain,batch,at)
    assert.equal(r.status,'seria transakcji')
    assert.equal(r.premium,250000)
    assert.equal(r.repeated.length,1)
    assert.ok(!JSON.stringify(r).includes('fixture'))
    assert.equal(review(chain,batch,at+300001).fresh,false)
    feed.accept({...trade,q:4,t:at+10},at)
    assert.ok(!review(chain,feed.drain(at),at).fresh)
})
test('Nieznana strona przy braku aktualnego kwotowania i odrzucanie opóźnionych komunikatów',()=>{
    const feed=tape([details])
    const trade={ev:'T',sym:ticker,t:at,p:5,s:250,q:1}
    assert.equal(feed.accept(trade,at).side,'?')
    assert.equal(feed.accept({...trade,q:2},at+16000),undefined)
    assert.equal(feed.drain(at+16000).dropped,1)
})

import {regime} from './usa.mjs'
test('Zgodność USA wymaga trzech ETF-ów i wszystkich siedmiu spółek',()=>{
    const etfs={SPY:-1,QQQ:-2,SMH:-3}, changes=[-1,-1,-1,-1,1,1,1]
    assert.equal(regime(etfs,changes).state,'zgodny spadek')
    assert.equal(regime({...etfs,SMH:1},changes).state,'mieszany')
    assert.equal(regime({...etfs,SPY:null},changes).complete,false)
    assert.equal(regime(etfs,changes.slice(1)).complete,false)
})
