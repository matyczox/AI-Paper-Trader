import assert from 'node:assert/strict'
import test from 'node:test'
import {sessionCutoff,regularOpen,regularClose,nextSession,isUsSession,usCalendar} from './sesje.mjs'
import {dailyBoard,focus,universe,sectorContext} from './usa.mjs'
import {traded} from './intraday-feed.mjs'
import {openDay,closeSession} from './portfel-intraday.mjs'
import {reactionBenchmark} from './reakcje-news.mjs'
import {gammaMap,collect,printInfo,reactions,latest} from './opcje-usa.mjs'
import {armData,optionArm,ruleDecision} from './arena-usa.mjs'
import {readFileSync} from 'node:fs'

const day='2026-12-11',open=regularOpen(day),now=open+601000
test('Kalendarz USA, czas letni i skrócone sesje',()=>{
    for(const d of usCalendar.closed) assert.ok(!openDay(d)&&!isUsSession(d))
    for(const d of usCalendar.early) assert.equal(closeSession(d)-regularOpen(d),210*60000)
    assert.equal(nextSession('2026-12-24'),'2026-12-28')
    assert.equal(nextSession('2027-12-31'),'2028-01-03')
    assert.equal(new Date(regularOpen('2027-03-15')).toISOString().slice(11,16),'13:30')
    assert.equal(sessionCutoff(new Date(regularClose('2026-12-24')+3599999)),'2026-12-23')
    assert.equal(sessionCutoff(new Date('2026-12-26T21:00Z')),'2026-12-24')
})
test('Półprzewodniki mają wspólny benchmark. Brak lub stara cena nie daje sygnału',()=>{
    assert.deepEqual(traded,universe)
    assert.equal(universe.length,13)
    for(const id of focus) assert.equal(reactionBenchmark(id),'SMH')
    const b=dailyBoard({SMH:{date:day,day:.02},MU:{date:day,day:.03},AMD:{date:'2026-12-10',day:.1}},day)
    assert.equal(b.covered,1)
    assert.equal(b.above,1)
    assert.equal(b.rows.find(r=>r.symbol==='MU').relative,1)
    assert.equal(dailyBoard().covered,0)
    const p={stocks:[{id:'MU',now:{movePct:4}}],market:{SMH:{current:{movePct:1}}}}
    const engine={barMs:300000,closedBars:(_,s)=>[{at:s==='MU'?open:open+300000}]}
    assert.equal(sectorContext(engine,{cursor:now},p).covered,0)
})
const row={details:{ticker:'O:MU261218C00100000',expiration_date:'2026-12-18',contract_type:'call',shares_per_contract:100,strike_price:100},
    greeks:{gamma:.02},open_interest:500,day:{volume:12},underlying_asset:{price:100,last_updated:now*1e6}}
const trade={price:5,size:250,sip_timestamp:(now-2000)*1e6}
const quote={bid_price:4.9,ask_price:5,sip_timestamp:(now-2200)*1e6}
test('Gamma brutto, kwotowania i próbki Massive bez połączenia z API',async()=>{
    assert.equal(gammaMap([row],100)[0].gross,100000)
    assert.equal(printInfo(trade,quote,now).side,'ask')
    assert.equal(printInfo(trade,{...quote,sip_timestamp:now*1e6},now).side,'?')
    assert.equal(printInfo(trade,quote,now-3000),null)
    const mock=async u=>({ok:true,json:async()=>({results:[u.pathname.includes('snapshot')?row:u.pathname.includes('trades')?trade:quote]})})
    const r=await collect('MU','fixture',mock,()=>now)
    assert.equal(r.prints[0].premium,125000)
    assert.equal(latest([r],now-1).length,0)
    assert.equal(latest([r],now+301000)[0].fresh,false)
    assert.equal(armData('base',[r],now).length,0)
    assert.equal(armData('flow',[r],now)[0].gamma.length,0)
    assert.equal(armData('gamma',[r],now)[0].prints.length,0)
    assert.equal(armData('both',[r],now)[0].prints.length,1)
    assert.equal(armData('both',[r],now+301000).length,0)
    await assert.rejects(collect('BTC-USD','fixture',mock,()=>now))
    await assert.rejects(collect('MU','fixture',async()=>({ok:true,json:async()=>({results:[row],next_url:'https://example.com'})}),()=>now))
})
test('Reakcje liczone od kolejnej pełnej świecy, bez dublowania i przyszłych cen',()=>{
    const r={symbol:'MU',receivedAt:now,day,fresh:true,prints:[{}]}
    const prices=close=>({bars:[{at:open+900000,open:100,close}]})
    const load=()=>({symbols:{MU:prices(104),SMH:prices(101)}})
    const a=reactions([r,r],load,open+1200000)
    assert.equal(a.length,1)
    assert.deepEqual(a[0].excessPp,{5:3})
    assert.deepEqual(reactions([r],load,open+1199999)[0].excessPp,{})
})
test('Kontrola mechaniczna działa tylko przy zgodnej obserwacji i wolnej gotówce',()=>{
    assert.equal(optionArm('usa-regula'),'rule')
    const engine={currentDay:()=>day,stamp:()=>regularClose(day),time:()=> '09:50'}
    const input={closeEt:'16:00',active:[],account:{free:1000},usSector:{rows:[{symbol:'MU',relativePp:1}]},
        optionsUSA:[{symbol:'MU',prints:[{side:'ask',type:'call',premium:200000}]}]}
    assert.equal(ruleDecision(engine,{cursor:now},input).decision.actions[0].id,'MU')
    input.usSector.rows[0].relativePp=null
    assert.deepEqual(ruleDecision(engine,{cursor:now},input).decision.actions,[])
})
test('Kod panelu parsuje się po zmianie kalendarza',()=>{
    const html=readFileSync(new URL('./widok.html',import.meta.url),'utf8')
    new Function(html.split('<script>')[1].split('</script>')[0])
})
