import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {createRetailSession} from './intraday-detal-sesja.mjs'
import {createIntradayEngine} from './intraday-engine.mjs'
import {modelDecision} from './intraday-modele.mjs'
import {openDay, closeSession, packOf, storeDecision} from './portfel-intraday.mjs'
import {regularOpen} from './sesje.mjs'

const day = '2026-11-23', previous = '2026-11-20', beforePrevious = '2026-11-19'
const open = regularOpen(day), cutoff = open - 15 * 60_000
const iso = value => new Date(value).toISOString()
const historicBar = (date, close) => ({date, open: close, high: close, low: close, close, volume: 1_000})
const bars = (final = 100) => Array.from({length: 12}, (_, i) =>
    ({at: open + i * 300_000, open: 100, high: 105, low: 95, close: i === 11 ? final : 100, volume: 100}))
const history = Object.fromEntries(['MU','SMH','SPY','NVDA'].map(symbol => [symbol, {
    currency:'USD', splits: [], bars: [historicBar(beforePrevious, 100), historicBar(previous, symbol === 'MU' ? 90 : 100)]}]))
const source = Object.fromEntries(Object.keys(history).map(symbol => [symbol, {
    splits:{}, byDay:{[day]:bars(symbol === 'MU' ? 96 : 100)}}]))
const market = {history, source, health:{history:{checkedAt:iso(cutoff-90_000)}}, events:[]}

function fixture(t) {
    const root = mkdtempSync(join(tmpdir(),'retail-session-check-'))
    t.after(() => rmSync(root,{recursive:true,force:true}))
    let now = cutoff - 60_000, loads = 0
    const calls = []
    const loadSources = async () => {
        loads++
        return [{source:'fidelity',url:'https://example.org/orders',sessionDate:previous,frequency:'daily',status:'ok',
            coverage:'próbka testowa',asOf:iso(closeSession(previous)+15*60_000),observedAt:iso(now),
            rows:[{symbol:'MU',buyPct:75,sellPct:25},{symbol:'NVDA',buyPct:80,sellPct:20}]}]
    }
    const session = (mode, owner = false) => createRetailSession({root, mode, isOwner:()=>owner, studyActive:()=>true,
        openDay,closeSession,previousSession:date=>date===day?previous:beforePrevious,
        clock:()=>now,loadSources,loadPositioning:async()=>[],
        invoke:async request=>{
            calls.push({...request,packet:JSON.parse(request.prompt.slice(request.prompt.indexOf('\n')+1))})
            return {model:request.model,reasoningEffort:request.reasoningEffort,thread:'fixture',reply:{p:0.7}}
        },onError:error=>assert.fail(error)})
    return {session,calls,loads:()=>loads,move:time=>{now=time}}
}

test('ta sama migawka w trzech portfelach oraz dowody w faktycznych pakietach Sol i Luna', async t=>{
    const f=fixture(t), control=f.session('kontrola',true), observations=f.session('dane'), reactions=f.session('reakcje')
    await control.refresh()
    await observations.refresh({force:true})
    assert.equal(f.loads(),1)
    const engine=createIntradayEngine({history,source,calendar:[day,'2026-11-24'],live:true,sessionClose:closeSession})
    const book={engine:engine.newState(),wake:[]}
    book.engine.cursor=cutoff
    const packets=[control,observations,reactions].map(session=>packOf(engine,book.engine,cutoff,market,book,session))
    assert.ok(!Object.hasOwn(packets[0],'retail'))
    assert.ok(!Object.hasOwn(packets[1].retail,'hypotheses'))
    assert.deepEqual(packets[1].retail.observations,packets[2].retail.observations)
    assert.ok(packets[2].retail.hypotheses.volatilityTargetFund)
    const rows=packets[1].retail.observations.sources.find(s=>s.source==='fidelity').rows
    const mu=rows.find(r=>r.symbol==='MU').evidenceId, nvda=rows.find(r=>r.symbol==='NVDA').evidenceId
    assert.ok(!packets[0].evidenceIds.includes(mu))
    let round=0
    const decision=await modelDecision(engine,book.engine,packets[2],{invoke:async (role,prompt)=>{
        if (++round===1) return {reply:{questions:[{id:'MU',question:'Jakie są zlecenia?'}]}}
        if(role==='luna') {
            const luna=JSON.parse(prompt.slice(prompt.indexOf('\n{')+1))
            assert.ok(luna.evidenceIds.includes(mu))
            assert.ok(!luna.evidenceIds.includes(nvda))
            return {model:'gpt-6-luna',reasoningEffort:'max',thread:'test',reply:{assessment:'Próbka zleceń MU.',sourceIds:[mu]}}
        }
        return {reply:{mode:'watch',next:'next',wake:[],notes:'obserwacja',actions:[],evidence:[mu],usedResearch:['MU']}}
    }})
    assert.deepEqual(storeDecision(book,engine,packets[2],decision,cutoff).decision.evidence,[mu])
    const early=observations.packet(cutoff-61_000,['MU'])
    assert.ok(!early.evidenceIds.includes(mu))
})

test('kwalifikacja, rozdział promptów i wynik wspólny przechodzą przez jeden cykl sesji', async t=>{
    const f=fixture(t), session=f.session('kontrola',true)
    await session.refresh()
    session.tick({day,data:market})
    f.move(cutoff+2_000)
    // Nowe odczyty przyniesione po 09:15 (w tym późniejsze kursy i newsy) nie mogą zmienić zamrożonego wejścia.
    const later={source,history:{...history,MU:{...history.MU,bars:[historicBar(previous,777)]}},
        health:{history:{checkedAt:iso(cutoff+1_000)}},
        events:[{id:'late',at:iso(cutoff-10_000),accessibleAt:iso(cutoff+1_000),text:'future-text',ids:['MU']}]}
    session.tick({day,data:later})
    await session.finish()
    assert.deepEqual(f.calls.map(c=>c.arm).sort(),['control','data','simulation'])
    const control=f.calls.find(c=>c.arm==='control').packet
    const retail=f.calls.find(c=>c.arm==='data').packet
    const sim=f.calls.find(c=>c.arm==='simulation').packet
    assert.equal(control.market.daily.MU.at(-1).close,90)
    assert.ok(!JSON.stringify(control).includes('future-text'))
    assert.ok(!control.retail && !control.groups && !retail.groups)
    assert.deepEqual(control.market,retail.market)
    assert.deepEqual(retail.retail,sim.retail)
    assert.ok(sim.groups.volatilityTargetFund)
    f.move(open+60*60_000-1)
    session.tick({day,data:market})
    assert.equal(session.dashboard().retailTrial.commonCases,0)
    f.move(open+60*60_000)
    session.tick({day,data:market})
    assert.equal(session.dashboard().retailTrial.commonCases,1)
    assert.ok(Math.abs(session.dashboard().retailTrial.brier.control-0.09)<1e-10)
    const restarted=f.session('kontrola',true)
    restarted.tick({day,data:market})
    await restarted.finish()
    assert.equal(restarted.dashboard().retailTrial.commonCases,1)
    assert.equal(f.calls.length,3)
})

test('późniejszy pierwszy odczyt nie kwalifikuje przeszłego poranka', async t=>{
    const f=fixture(t), session=f.session('kontrola',true)
    f.move(cutoff+10_000)
    await session.refresh()
    session.tick({day,data:market})
    await session.finish()
    assert.deepEqual(f.calls.map(c=>c.arm),['control'])
    assert.equal(session.dashboard().retailTrial.unknown,1)
    assert.equal(session.dashboard().retailTrial.brier.control,null)
})
