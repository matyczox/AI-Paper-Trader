// Testy areny na syntetycznych księgach dwóch wersji. Bez modeli i bez sieci; stan zapisuje tylko w katalogach tymczasowych.
// Uruchomienie: node test-arena.mjs
import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createHash } from 'node:crypto'
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { promisify } from 'node:util'
import * as arena from './arena.mjs'
import { registerPolicy } from './plan-ai.mjs'
import { nextDay, regularOpen } from './sesje.mjs'

let yahooResponse
const originalExecFile = childProcess.execFile
const testExecFile = (...args) => originalExecFile(...args)
testExecFile[promisify.custom] = (...args) => yahooResponse ? yahooResponse(...args) : originalExecFile[promisify.custom](...args)
childProcess.execFile = testExecFile
syncBuiltinESMExports()
const { openDay, closeSession } = await import('./portfel-intraday.mjs')
childProcess.execFile = originalExecFile
syncBuiltinESMExports()

process.env.ARENA_TEST_NO_RUNNER = '1'
const here = dirname(fileURLToPath(import.meta.url))
const bar = 300_000
let passed = 0
const test = async (name, fn) => {
    try { await fn(); passed++; console.log('OK   ' + name) } catch (error) { console.log('FAIL ' + name + '\n' + error.stack); process.exitCode = 1 }
}
const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex')

// ---------- środowisko ----------
function sessions(from, count) {
    const days = []
    for (let day = from; days.length < count; day = nextDay(day)) if (openDay(day)) days.push(day)
    return days
}
function makeRoot() {
    const root = mkdtempSync(join(tmpdir(), 'arena-test-'))
    for (const name of ['arena.mjs', 'intraday-engine.mjs', 'sesje.mjs', 'kierunek.mjs', 'warianty.mjs']) copyFileSync(join(here, name), join(root, name))
    writeFileSync(join(root, 'portfel-intraday.mjs'), '// atrapa runnera\n')
    writeFileSync(join(root, 'WNIOSKI.md'), '# Wnioski\n')
    return root
}
const calendar = { openDay, closeSession, reviewStart: day => regularOpen(day) - 30 * 60_000, firstDay: '2026-11-23' }
const startNow = new Date('2026-11-21T15:00:00Z')

// Księga w formacie portfel-5m.json: engine.daily, engine.orders, engine.maxDrawdown.
function writeLedger(folder, days, returnsPct, trades = []) {
    let equity = 10_000
    const daily = days.map((day, i) => {
        if (returnsPct[i] === null) return null
        equity *= 1 + returnsPct[i] / 100
        return { day, at: new Date(regularOpen(day)).toISOString(), equity, realized: 0, markToMarket: 0, reserved: 0, free: equity }
    }).filter(Boolean)
    const orders = trades.map((trade, i) => ({ orderId: 'T' + i, id: trade.symbol, symbol: trade.symbol, side: trade.side ?? 'long', status: 'closed',
        budgetUsd: trade.budget ?? 500,
        entry: { day: trade.day, bar: new Date(regularOpen(trade.day) + (trade.from ?? 10) * bar).toISOString(), price: trade.entryPrice ?? 100 },
        exit: { day: trade.day, bar: new Date(regularOpen(trade.day) + (trade.to ?? 40) * bar).toISOString(), price: trade.exitPrice ?? 101, pnl: trade.pnl ?? 5, reason: 'hold-sessions' } }))
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'portfel-5m.json'), JSON.stringify({ version: 1, engine: { daily, orders, maxDrawdown: 0 } }))
}
function candleBars(day, symbol, seed) {
    let a = seed + day.charCodeAt(9) * 31 + symbol.charCodeAt(0), price = 100 + (symbol.charCodeAt(0) % 20)
    const next = () => { a = (a * 1103515245 + 12345) % 2147483648; return a / 2147483648 }
    return Array.from({ length: (closeSession(day) - regularOpen(day)) / bar }, (_, i) => {
        const open = price, close = price * (1 + (next() - 0.5) * 0.004)
        price = close
        return { at: regularOpen(day) + i * bar, open, high: Math.max(open, close) * 1.001, low: Math.min(open, close) * 0.999, close, volume: 1000 }
    })
}
const stubFetcher = async (symbol, day) => candleBars(day, symbol, 7)
async function writeCandles(root, days, symbols = ['MU']) {
    for (const day of days) await arena.collectCandles(root, day, { symbols, fetcher: stubFetcher })
}
async function scenario({ main = null, challenger, count = 36, trades = 25, withCandles = true, mutate } = {}) {
    const root = makeRoot()
    await arena.arenaNew(root, 'cand', 'hipoteza testowa', 'zmiana testowa')
    await arena.arenaStart(root, 'cand', { now: startNow, calendar })
    const days = sessions('2026-11-23', count)
    const tradeRows = Array.from({ length: trades }, (_, i) => ({ symbol: 'MU', day: days[i % days.length], pnl: 5 }))
    writeLedger(root, days, main ?? days.map(() => 0), tradeRows)
    writeLedger(join(root, 'warianty', 'wariant-cand'), days, challenger ?? days.map(() => 0.1), tradeRows)
    if (withCandles) await writeCandles(root, days)
    if (mutate) await mutate(root, days)
    return { root, days }
}
const evaluate = (root, now = new Date('2027-03-01T00:00:00Z')) => arena.arenaEvaluate(root, { fetcher: stubFetcher, now })
const cleanup = root => rmSync(root, { recursive: true, force: true })

// ---------- testy ----------
await test('statystyki: test znaków, tydzień, obsunięcie', () => {
    const t = arena.signTest([1, 1, 1, 1, 1, 1])
    assert.equal(t.wins, 6); assert.ok(Math.abs(t.p - 1 / 64) < 1e-12)
    assert.equal(arena.signTest([0, 0]).p, 1)
    assert.equal(arena.signTest([1, -1]).p, 0.75)
    assert.equal(arena.weekOf('2026-11-27'), '2026-11-23'); assert.equal(arena.weekOf('2026-11-29'), '2026-11-23'); assert.equal(arena.weekOf('2026-11-30'), '2026-11-30')
    assert.ok(Math.abs(arena.drawdownPp([1, -2, -1, 4]) - 3) < 1e-12)
})

await test('koszt transakcji zgodny ze wzorem silnika i z fee z kodu silnika', () => {
    const { fee } = arena.engineCosts(here)
    assert.equal(fee, 0.001)
    // long: kupno po cenie z kosztem, sprzedaż po cenie z kosztem
    const pnl = arena.tradePnl('long', 1000, 100, 110, '2026-11-23', '2026-11-23', fee)
    const cost = 100 * 1.001, shares = 1000 / cost
    assert.ok(Math.abs(pnl - shares * (110 * 0.999 - cost)) < 1e-9)
    // short: pożyczka 3% rocznie według dni kalendarzowych
    const short = arena.tradePnl('short', 1000, 100, 90, '2026-11-23', '2026-11-24', fee)
    const shares2 = 1000 / 100
    assert.ok(Math.abs(short - (-1 * shares2 * (90 * 1.001 - 100 * 0.999) - 1000 * 0.03 * 2 / 365)) < 1e-9)
})

await test('placebo: deterministyczne przy stałym ziarnie, zależne od ziarna', async () => {
    const root = makeRoot()
    const days = sessions('2026-11-23', 3)
    await writeCandles(root, days)
    const candles = arena.loadCandles(root)
    const trades = [{ symbol: 'MU', side: 'long', budget: 500, entryDay: days[0], entryAt: regularOpen(days[0]) + 10 * bar, exitDay: days[0], exitAt: regularOpen(days[0]) + 40 * bar, pnl: 12 },
        { symbol: 'MU', side: 'short', budget: 500, entryDay: days[1], entryAt: regularOpen(days[1]) + 5 * bar, exitDay: days[2], exitAt: regularOpen(days[2]) + 20 * bar, pnl: -3 }]
    const a = arena.placebo(trades, candles, { fee: 0.001, draws: 300 }), b = arena.placebo(trades, candles, { fee: 0.001, draws: 300 })
    assert.deepEqual(a, b)
    assert.equal(a.trades, 2); assert.equal(a.skipped, 0)
    assert.notDeepEqual(arena.placebo(trades, candles, { fee: 0.001, draws: 300, seed: 1 }).placeboMeanUsd, a.placeboMeanUsd)
    assert.ok(a.percentile >= 0 && a.percentile <= 100)
    // transakcja bez świec jest pomijana i liczona
    const missing = arena.placebo([{ ...trades[0], symbol: 'ZZZ' }], candles, { fee: 0.001, draws: 50 })
    assert.equal(missing.skipped, 1); assert.equal(missing.percentile, null)
    cleanup(root)
})

await test('placebo: brak całej sesji między wejściem i wyjściem wyklucza transakcję', async () => {
    const root = makeRoot()
    const days = sessions('2026-11-23', 3)
    await writeCandles(root, [days[0], days[2]])
    const trade = { symbol:'MU', side:'long', budget:500, entryDay:days[0], entryAt:regularOpen(days[0]) + bar,
        exitDay:days[2], exitAt:regularOpen(days[2]) + 2 * bar, pnl:12 }
    const partial = arena.placebo([trade], arena.loadCandles(root, calendar), {fee:0.001, calendar})
    assert.equal(partial.skipped, 1)
    assert.equal(partial.percentile, null)
    await writeCandles(root, [days[1]])
    assert.equal(arena.placebo([trade], arena.loadCandles(root, calendar), {fee:0.001, calendar}).trades, 1)
    cleanup(root)
})

await test('Yahoo: 78 zwykłych i 42 skrócone świece przechodzą; brak otwarcia wymaga kolejnego źródła', async () => {
    const root = makeRoot()
    const originalNow = Date.now
    Date.now = () => Date.parse('2026-11-28T14:00:00Z')
    try {
        for (const [day, expected] of [['2026-11-20', 78], ['2026-11-27', 42]]) {
            const calls = []
            yahooResponse = async (exe, args) => {
                assert.equal(exe, 'curl.exe')
                const url = new URL(args.at(-1))
                const symbol = decodeURIComponent(url.pathname.split('/').at(-1))
                calls.push(url.hostname)
                const bars = candleBars(day, symbol, 7)
                if (day === '2026-11-27' && url.hostname.startsWith('query1')) bars.shift()
                const quote = Object.fromEntries(['open','high','low','close','volume'].map(key => [key, bars.map(row => row[key])]))
                const result = {meta:{symbol}, timestamp:bars.map(row => row.at / 1000), indicators:{quote:[quote]}}
                return {stdout:JSON.stringify({chart:{result:[result]}}),stderr:''}
            }
            const result = await arena.collectCandles(root, day)
            assert.deepEqual(result.missing, [])
            assert.ok(result.saved)
            const rows = arena.loadCandles(root, calendar).days[day]
            assert.equal(rows.SPY.length, expected)
            assert.equal(rows.SMH.length, expected)
            assert.equal(rows.SMH[0].at, regularOpen(day))
            assert.equal(rows.SMH.at(-1).at, closeSession(day) - bar)
            assert.equal(calls.length, day === '2026-11-27' ? 4 : 2)
        }
    } finally {
        Date.now = originalNow
        yahooResponse = null
        cleanup(root)
    }
})

await test('brakująca świeca z archiwum z prawidłowym hashem wymaga uzupełnienia', async () => {
    const root = makeRoot()
    const day = '2026-11-20'
    const bars = {SMH:candleBars(day, 'SMH', 7).slice(1), SPY:candleBars(day, 'SPY', 7)}
    const dir = join(root, 'arena', 'swiece')
    mkdirSync(dir, {recursive:true})
    const original = join(dir, day + '.json')
    writeFileSync(original, JSON.stringify({day, bars, sha256:createHash('sha256').update(JSON.stringify(bars)).digest('hex')}))
    const oldHash = sha(original)
    assert.equal(arena.loadCandles(root, calendar).days[day].SMH, undefined)
    const extra = await arena.collectCandles(root, day, {fetcher:stubFetcher})
    assert.ok(extra.saved.includes('.uzup-'))
    assert.equal(sha(original), oldHash)
    assert.equal(arena.loadCandles(root, calendar).days[day].SMH.length, 78)
    cleanup(root)
})

await test('świece: zapis jednorazowy, hash, brak nadpisania, uzupełnienie osobnym plikiem', async () => {
    const root = makeRoot()
    const day = '2026-11-23'
    const first = await arena.collectCandles(root, day, { symbols: ['MU'], fetcher: stubFetcher })
    assert.ok(first.saved.endsWith(day + '.json'))
    const before = sha(first.saved)
    assert.equal((await arena.collectCandles(root, day, { symbols: ['MU'], fetcher: stubFetcher })).saved, null)
    const extra = await arena.collectCandles(root, day, { symbols: ['MU', 'NVDA'], fetcher: stubFetcher })
    assert.ok(extra.saved.includes('.uzup-')); assert.equal(sha(first.saved), before)
    const loaded = arena.loadCandles(root)
    assert.deepEqual(Object.keys(loaded.days[day]).sort(), ['MU', 'NVDA', 'SMH', 'SPY'])
    const file = JSON.parse(readFileSync(first.saved, 'utf8'))
    assert.ok(file.fetchedAt && file.sha256 && file.instruments.includes('SMH'))
    writeFileSync(first.saved, JSON.stringify({ ...file, bars: { ...file.bars, MU: [] } }))
    assert.equal(arena.loadCandles(root).corrupt.length, 1)
    cleanup(root)
})

await test('porównanie: dzienne wyniki, różnice i punkt odniesienia SMH', async () => {
    const { root, days } = await scenario({ count: 10, trades: 3 })
    const r = (await evaluate(root)).challengers.cand
    assert.equal(r.commonSessions, 10); assert.equal(r.missing, 0)
    assert.ok(Math.abs(r.meanDiffPp - 0.1) < 1e-3, String(r.meanDiffPp))
    assert.ok(Math.abs(r.challenger.returnPct - ((1.001 ** 10 - 1) * 100)) < 1e-3)
    assert.equal(r.main.returnPct, 0)
    assert.equal(r.challenger.benchmarkSessions, 10)
    assert.equal(r.through, days.at(-1))
    cleanup(root)
})

const only = (r, name) => { assert.equal(r.conditions[name], false, name + ' powinien być niespełniony'); for (const [k, v] of Object.entries(r.conditions)) if (k !== name) assert.equal(v, true, k + ' powinien być spełniony') }

await test('awans: wszystkie warunki spełnione', async () => {
    const { root } = await scenario({})
    const r = (await evaluate(root)).challengers.cand
    assert.equal(r.passed, true, JSON.stringify(r.conditions))
    cleanup(root)
})
await test('warunek: za mało wspólnych sesji', async () => {
    const { root } = await scenario({ count: 29 })
    only((await evaluate(root)).challengers.cand, 'sesje'); cleanup(root)
})
await test('warunek: za mało transakcji pretendenta', async () => {
    const { root } = await scenario({ trades: 19 })
    only((await evaluate(root)).challengers.cand, 'transakcje'); cleanup(root)
})
await test('warunek: ujemna średnia różnica', async () => {
    const { root } = await scenario({ challenger: Array(36).fill(-0.1) })
    const r = (await evaluate(root)).challengers.cand
    assert.equal(r.conditions.sredniaDodatnia, false); assert.equal(r.passed, false); cleanup(root)
})
await test('warunek: dodatnia suma tylko dzięki najlepszemu dniowi', async () => {
    const returns = Array(36).fill(-0.1); returns[3] = 10
    const { root } = await scenario({ challenger: returns })
    const r = (await evaluate(root)).challengers.cand
    assert.ok(r.meanDiffPp > 0); assert.equal(r.conditions.sredniaDodatnia, true); assert.equal(r.conditions.bezNajlepszegoDnia, false)
    assert.equal(r.passed, false); cleanup(root)
})
await test('warunek: test znaków na tygodniach (i próg dzielony przez liczbę aktywnych)', async () => {
    // tygodnie na przemian +0,3 i -0,1 na dzień: średnia i suma bez najlepszego dodatnie, ale 4 z 8 tygodni dodatnich
    const days = sessions('2026-11-23', 40)
    const returns = days.map(day => (Math.floor((Date.parse(arena.weekOf(day)) - Date.parse('2026-11-23')) / (7 * 86_400_000)) % 2 === 0) ? 0.3 : -0.1)
    const { root } = await scenario({ challenger: returns, count: 40 })
    const r = (await evaluate(root)).challengers.cand
    assert.equal(r.conditions.sredniaDodatnia, true); assert.equal(r.conditions.bezNajlepszegoDnia, true)
    assert.equal(r.conditions.testTygodni, false); assert.equal(r.passed, false)
    cleanup(root)
    // próg: p = 1/256 przy 8 dodatnich tygodniach; przy 3 aktywnych próg 0,05/3 nadal przechodzi, a przy ścisłym 0,001 nie
    const { root: ok } = await scenario({})
    const good = (await evaluate(ok)).challengers.cand
    assert.ok(good.weeklyTest.p <= good.weeklyTest.threshold); assert.equal(good.weeklyTest.threshold, 0.05)
    cleanup(ok)
})
await test('próg testu znaków dzieli się przez liczbę aktywnych pretendentów', async () => {
    const root = makeRoot()
    for (const id of ['a', 'b', 'c']) { await arena.arenaNew(root, id, 'h', 'z'); await arena.arenaStart(root, id, { now: startNow, calendar }) }
    const days = sessions('2026-11-23', 36)
    writeLedger(root, days, days.map(() => 0))
    for (const id of ['a', 'b', 'c']) writeLedger(join(root, 'warianty', 'wariant-' + id), days, days.map(() => 0.1))
    await writeCandles(root, days)
    const out = await evaluate(root)
    assert.equal(out.challengers.a.weeklyTest.active, 3); assert.ok(Math.abs(out.challengers.a.weeklyTest.threshold - 0.05 / 3) < 1e-4)
    cleanup(root)
})
await test('warunek: obsunięcie pretendenta większe niż wersji głównej + 2 pp', async () => {
    const returns = Array(36).fill(0.3); returns[10] = -5
    const { root } = await scenario({ challenger: returns })
    const r = (await evaluate(root)).challengers.cand
    only(r, 'obsuniecie'); assert.ok(r.challenger.drawdownPp > r.main.drawdownPp + 2)
    cleanup(root)
})
await test('braki danych: pominięte sesje są liczone, więcej niż 5 unieważnia pretendenta', async () => {
    const returns = Array(36).fill(0.1); for (const i of [3, 8, 12, 16, 20]) returns[i] = null
    const { root } = await scenario({ challenger: returns })
    const r = (await evaluate(root)).challengers.cand
    assert.equal(r.missing, 5); assert.equal(r.commonSessions, 31); assert.equal(r.conditions.braki, true)
    // dzień po przerwie obejmuje obie sesje po obu stronach
    assert.equal(r.skipped.length, 5)
    cleanup(root)
    const six = Array(36).fill(0.1); for (const i of [3, 8, 12, 16, 20, 24]) six[i] = null
    const { root: root2 } = await scenario({ challenger: six })
    const out = await evaluate(root2)
    assert.equal(out.outcomes[0].outcome, 'uniewazniony')
    assert.equal(arena.loadState(root2).versions.cand.status, 'uniewazniony')
    assert.ok(readFileSync(join(root2, 'WNIOSKI.md'), 'utf8').includes('unieważniony'))
    cleanup(root2)
})
await test('limit 90 wspólnych sesji bez zaliczenia: odrzucony · nie wykazano', async () => {
    const { root } = await scenario({ count: 90, challenger: Array(90).fill(-0.05) })
    const out = await evaluate(root)
    assert.equal(out.outcomes[0].outcome, 'odrzucony')
    const state = arena.loadState(root)
    assert.equal(state.versions.cand.status, 'odrzucony'); assert.equal(arena.labels.odrzucony, 'odrzucony · nie wykazano')
    assert.ok(arena.readEvents(root).some(e => e.type === 'odrzucony'))
    assert.ok(readFileSync(join(root, 'WNIOSKI.md'), 'utf8').includes('odrzucony'))
    assert.equal(arena.counters(state).rejected, 1)
    cleanup(root)
})
await test('brak świec: 90 sesji i dodatnie wyniki pozostawiają próbę aktywną', async () => {
    const {root} = await scenario({count:90, withCandles:false})
    const out = await evaluate(root, new Date('2028-01-01T00:00:00Z'))
    const r = out.challengers.cand
    assert.equal(r.commonSessions, 90)
    assert.equal(r.conditions.benchmark, false)
    assert.equal(r.conditions.placebo, false)
    assert.equal(r.challenger.benchmarkSessions, 0)
    assert.equal(r.challenger.placebo.trades, 0)
    assert.equal(r.passed, false)
    assert.deepEqual(out.outcomes, [])
    assert.equal(arena.loadState(root).versions.cand.status, 'aktywny')
    assert.deepEqual(arena.arenaView(root).rows[0].coverage, r.coverage)
    cleanup(root)
})
await test('pełne SMH i SPY nie zastępują świec placebo', async () => {
    const {root, days} = await scenario({withCandles:false})
    await writeCandles(root, days, [])
    const partial = (await evaluate(root)).challengers.cand
    assert.equal(partial.conditions.benchmark, true)
    assert.equal(partial.conditions.placebo, false)
    assert.equal(partial.passed, false)
    await writeCandles(root, days)
    const complete = await evaluate(root)
    assert.equal(complete.challengers.cand.coverage.ready, true)
    assert.equal(complete.outcomes[0].outcome, 'awans')
    cleanup(root)
})
await test('unieważnienie po zmianie pliku pretendenta (zmiana, dodanie, usunięcie)', async () => {
    for (const change of [folder => writeFileSync(join(folder, 'portfel-intraday.mjs'), '// zmiana\n'),
        folder => writeFileSync(join(folder, 'nowy.mjs'), 'export {}\n'), folder => rmSync(join(folder, 'warianty.mjs'))]) {
        const { root } = await scenario({ count: 10, trades: 2 })
        change(join(root, 'warianty', 'wariant-cand'))
        const out = await evaluate(root)
        assert.equal(out.outcomes[0].outcome, 'uniewazniony', out.outcomes[0].reason)
        assert.ok(arena.readEvents(root).some(e => e.type === 'uniewazniony' && /po starcie/.test(e.reason)))
        cleanup(root)
    }
})
await test('unieważnienie po zmianie pliku chronionego u pretendenta lub w wersji głównej', async () => {
    const { root } = await scenario({ count: 10, trades: 2 })
    writeFileSync(join(root, 'warianty', 'wariant-cand', 'kierunek.mjs'), '// inny\n')
    const out = await evaluate(root)
    assert.equal(out.outcomes[0].outcome, 'uniewazniony'); assert.match(out.outcomes[0].reason, /chroniony: kierunek\.mjs/)
    cleanup(root)
})
await test('odmowa startu przy różnym pliku chronionym', async () => {
    for (const name of arena.protectedFiles) {
        const root = makeRoot()
        await arena.arenaNew(root, 'x', 'h', 'z')
        writeFileSync(join(root, 'warianty', 'wariant-x', name), readFileSync(join(root, name), 'utf8') + '\n// zmiana\n')
        await assert.rejects(() => arena.arenaStart(root, 'x', { now: startNow, calendar }), /Odmowa startu.*chroniony/)
        assert.equal(arena.loadState(root).versions.x.status, 'zaproponowany')
        cleanup(root)
    }
})
await test('limit trzech aktywnych pretendentów, licznik zaliczone x z y', async () => {
    const root = makeRoot()
    for (const id of ['a', 'b', 'c', 'd']) await arena.arenaNew(root, id, 'h ' + id, 'z')
    for (const id of ['a', 'b', 'c']) await arena.arenaStart(root, id, { now: startNow, calendar })
    await assert.rejects(() => arena.arenaStart(root, 'd', { now: startNow, calendar }), /Limit 3/)
    let c = arena.counters(arena.loadState(root))
    assert.deepEqual([c.passed, c.total, c.active], [0, 3, 3])
    arena.arenaStop(root, 'c', 'test')
    await arena.arenaStart(root, 'd', { now: startNow, calendar })
    c = arena.counters(arena.loadState(root))
    assert.deepEqual([c.passed, c.total], [0, 4])
    assert.equal(arena.arenaView(root).counter.total, 4)
    const types = arena.readEvents(root).map(e => e.type)
    assert.equal(types.filter(t => t === 'zaproponowany').length, 4); assert.equal(types.filter(t => t === 'start').length, 4); assert.ok(types.includes('wycofany'))
    cleanup(root)
})
await test('start wyznacza najbliższą sesję, która jeszcze się nie zaczęła', async () => {
    const root = makeRoot()
    await arena.arenaNew(root, 'a', 'h', 'z'); await arena.arenaNew(root, 'b', 'h', 'z')
    const sat = await arena.arenaStart(root, 'a', { now: startNow, calendar })
    assert.equal(sat.version.startDay, '2026-11-23')
    const late = await arena.arenaStart(root, 'b', { now: new Date(regularOpen('2026-11-24') - 10 * 60_000), calendar })   // 10 min przed otwarciem: przegląd już trwa
    assert.equal(late.version.startDay, '2026-11-25')
    cleanup(root)
})
await test('awans przełącza wersję główną, dopisuje rejestr i WNIOSKI.md', async () => {
    const { root } = await scenario({})
    const before = readFileSync(join(root, 'WNIOSKI.md'), 'utf8')
    const out = await evaluate(root)
    assert.equal(out.outcomes[0].outcome, 'awans')
    const state = arena.loadState(root)
    assert.equal(state.main.id, 'cand'); assert.equal(state.main.folder, 'warianty/wariant-cand')
    assert.equal(state.versions.glowny.status, 'wycofany'); assert.equal(state.versions.cand.status, 'glowna')
    assert.deepEqual([arena.counters(state).passed, arena.counters(state).total], [1, 1])
    const events = arena.readEvents(root)
    assert.ok(events.some(e => e.type === 'awans' && e.id === 'cand' && e.folder === 'warianty/wariant-cand'))
    assert.ok(events.some(e => e.type === 'wycofany' && e.id === 'glowny'))
    const after = readFileSync(join(root, 'WNIOSKI.md'), 'utf8')
    assert.ok(after.startsWith(before) && after.includes('cand awansowany') && /Test znaków/.test(after))
    assert.equal(arena.mainFolderOf(root), join(root, 'warianty', 'wariant-cand'))
    // kolejna ocena nie duplikuje wpisu
    await evaluate(root)
    assert.equal(readFileSync(join(root, 'WNIOSKI.md'), 'utf8').split('awansowany').length, 2)
    // nowy pretendent kopiuje już nową wersję główną
    await arena.arenaNew(root, 'next', 'h', 'z')
    assert.equal(JSON.parse(readFileSync(join(root, 'warianty', 'wariant-next', 'wariant.json'), 'utf8')).parent, 'cand')
    cleanup(root)
})
await test('rejestr jest tylko do dopisywania, każde zdarzenie ma at, type, id', async () => {
    const { root } = await scenario({ count: 12, trades: 2 })
    await evaluate(root)
    const first = readFileSync(join(root, 'arena', 'arena.jsonl'), 'utf8')
    await evaluate(root)
    const second = readFileSync(join(root, 'arena', 'arena.jsonl'), 'utf8')
    assert.ok(second.startsWith(first) && second.length > first.length)
    for (const e of arena.readEvents(root)) assert.ok(e.at && e.type && e.id)
    cleanup(root)
})
await test('widok areny: brak katalogu = null, z areną wiersze i licznik', async () => {
    const empty = makeRoot()
    assert.equal(arena.arenaView(empty), null)
    const { root } = await scenario({ count: 12, trades: 2 })
    await evaluate(root)
    const view = arena.arenaView(root)
    assert.equal(view.rows[0].id, 'cand'); assert.equal(view.rows[0].sessions, 12); assert.equal(view.rows[0].target, 30)
    assert.ok(Number.isFinite(view.rows[0].diffPp)); assert.ok(Number.isFinite(view.counter.total))
    cleanup(empty); cleanup(root)
})
await test('dane wspólne: kopia pretendenta wskazuje folder główny, własne dane kopiują analiza.json', async () => {
    const root = makeRoot()
    writeFileSync(join(root, 'analiza.json'), '{"at":"2026-11-20T00:00:00Z"}')
    await arena.arenaNew(root, 'sh', 'h', 'z')
    await arena.arenaNew(root, 'own', 'h', 'z', { ownData: true })
    const shared = JSON.parse(readFileSync(join(root, 'warianty', 'wariant-sh', 'wariant.json'), 'utf8'))
    assert.equal(shared.sharedData, '../..'); assert.equal(existsSync(join(root, 'warianty', 'wariant-sh', 'analiza.json')), false)
    const own = JSON.parse(readFileSync(join(root, 'warianty', 'wariant-own', 'wariant.json'), 'utf8'))
    assert.equal(own.sharedData, null); assert.ok(existsSync(join(root, 'warianty', 'wariant-own', 'analiza.json')))
    cleanup(root)
})
await test('plan-ai polityka zapisuje propozycję i nie zmienia bieżącej instrukcji', () => {
    const book = { trades: [{ id: 'T1', status: 'closed', exit: { pnl: 1 } }], policies: [], proposals: [], decisions: [] }
    const next = registerPolicy(book, { hypothesis: 'h', instructions: 'nowa instrukcja', criterion: 'k', basedOn: ['T1'] }, new Date('2026-12-01T00:00:00Z'))
    assert.deepEqual(next.policies, []); assert.equal(next.proposals.length, 1)
    assert.equal(next.proposals[0].status, 'propozycja'); assert.equal(next.proposals[0].instructions, 'nowa instrukcja')
    assert.throws(() => registerPolicy(book, { hypothesis: 'h', instructions: 'i', criterion: 'k', basedOn: ['brak'] }, new Date()))
})

console.log('\nZaliczone testy: ' + passed)
