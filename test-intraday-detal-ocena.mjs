import assert from 'node:assert/strict'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'

const source = dirname(fileURLToPath(import.meta.url))
const day = '2026-11-23'
const next = '2026-11-24'
const rows = ['glowny', 'detal-dane', 'detal-reakcje']
const read = file => JSON.parse(readFileSync(file, 'utf8'))
const write = (file, value) => writeFileSync(file, JSON.stringify(value))

async function fixture(context) {
    const root = mkdtempSync(join(tmpdir(), 'papier-ocena-detalu-'))
    context.after(() => {
        assert.equal(dirname(resolve(root)), resolve(tmpdir()))
        rmSync(root, { recursive: true, force: true })
    })
    for (const name of readdirSync(source).filter(name => name.endsWith('.mjs') || name === 'widok.html')) {
        copyFileSync(join(source, name), join(root, name))
    }
    const load = name => import(pathToFileURL(join(root, name)).href)
    const [{ assessClosedRetailSession, startRetailAssessment }, { provisionRetailArena }, calendar, { regularOpen }, { collectCandles, readEvents }] = await Promise.all([
        load('intraday-detal-ocena.mjs'), load('detal-arena.mjs'), load('portfel-intraday.mjs'), load('sesje.mjs'), load('arena.mjs'),
    ])
    await provisionRetailArena(root, { now: new Date('2026-11-22T16:00:00Z'), calendar, runner: async () => '' })
    write(join(root, 'rynek.json'), { updated: '2026-11-22T16:00:00Z', syntheticMarker: 'dane rynku' })
    const capture = () => {
        const panel = readFileSync(join(root, 'panel.html'), 'utf8')
        return JSON.parse(panel.match(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/)[1])
    }
    const ledger = (id, equity, date = day) => write(join(id === 'glowny' ? root : join(root, 'warianty', 'wariant-' + id), 'portfel-5m.json'),
        { engine: { daily: [{ day: date, equity }], orders: [] }, view: { equity } })
    const candles = (symbol, date) => Array.from({ length: (calendar.closeSession(date) - regularOpen(date)) / 300_000 },
        (_, i) => ({ at: regularOpen(date) + i * 300_000, open: 100, high: 101, low: 99, close: 100 }))
    const resultFile = join(root, 'arena', 'wyniki.json')
    return { root, close: calendar.closeSession(day), reviewStart: calendar.reviewStart(next), resultFile, ledger, candles, capture,
        archive: date => collectCandles(root, date, { calendar, fetcher: candles }),
        run: options => assessClosedRetailSession(root, day, options), events: () => readEvents(root), startRetailAssessment }
}

test('odłączony proces sam uruchamia sędziego i zapisuje widok w katalogu głównym', async context => {
    const f = await fixture(context)
    const historical = '2025-11-20'
    const stateFile = join(f.root, 'arena', 'stan.json'), state = read(stateFile)
    for (const version of Object.values(state.versions)) version.compareFrom = historical
    write(stateFile, state)
    f.ledger('glowny', 10000, historical)
    f.ledger('detal-dane', 10100, historical)
    f.ledger('detal-reakcje', 9950, historical)
    await f.archive(historical)
    assert.equal(existsSync(f.resultFile), false)
    assert.equal(f.startRetailAssessment(f.root, historical), true)
    const revisionFile = join(f.root, 'panel-wersja.js'), lock = join(f.root, 'odswiezanie.lock')
    for (let i = 0; i < 150 && (!existsSync(revisionFile) || existsSync(lock)); i++) await wait(40)
    const log = join(f.root, 'arena', 'detal-ocena.log')
    assert.ok(existsSync(revisionFile), existsSync(log) ? readFileSync(log, 'utf8') : 'Brak panelu po ocenie potomnej')
    assert.equal(read(f.resultFile).challengers['detal-dane'].coverage.ready, true)
    const data = f.capture()
    assert.equal(data.syntheticMarker, 'dane rynku')
    assert.equal(data.arena.rows.find(row => row.id === 'detal-dane').returnPct, 1)
})

test('czeka na ostatnią księgę, korzysta z sędziego i odświeża prawdziwy widok bez ponownej oceny', async context => {
    const f = await fixture(context)
    f.ledger('glowny', 10000)
    f.ledger('detal-dane', 10100)
    assert.equal((await f.run({ clock: () => f.close - 1, fetcher: f.candles })).status, 'not-closed')
    assert.equal(existsSync(f.resultFile), false)
    assert.equal(existsSync(join(f.root, 'arena', 'detal-ocena.log')), false)
    assert.equal(f.startRetailAssessment(f.root, '2999-06-06'), false)

    let retries = 0
    const result = await f.run({ clock: () => f.close + 1000, fetcher: f.candles, pause: async () => {
        retries++
        f.ledger('detal-reakcje', 9800)
    } })
    assert.equal(retries, 1)
    assert.equal(result.status, 'assessed')
    assert.equal(result.report.challengers['detal-dane'].coverage.ready, true)
    const previousEvents = f.events()
    const snapshot = f.capture()
    assert.equal(snapshot.arena.rows.find(row => row.id === 'detal-dane').returnPct, 1)
    assert.equal(snapshot.arena.rows.find(row => row.id === 'detal-reakcje').drawdownPp, 2)
    assert.equal(snapshot.syntheticMarker, 'dane rynku')
    rmSync(join(f.root, 'rynek.json'))
    assert.equal((await f.run({ clock: () => f.close + 1500, fetcher: () => assert.fail('Ponowne pobranie') })).status, 'already-assessed')
    assert.deepEqual(f.events(), previousEvents)
    assert.equal(f.capture().panelVersion, snapshot.panelVersion)
})

test('brakujące świece uzupełnia przy kolejnym starcie, przed przygotowaniem bieżącej sesji', async context => {
    const f = await fixture(context)
    for (const id of rows) f.ledger(id, 10000)
    const first = await f.run({ clock: () => f.close + 1000, fetcher: (symbol, date) => symbol === 'SPY' ? f.candles(symbol, date) : [] })
    assert.equal(first.report.challengers['detal-dane'].coverage.ready, false)
    assert.equal((await f.run({ clock: () => f.reviewStart + 10, fetcher: f.candles })).status, 'review-active')
    const second = await f.run({ clock: () => f.reviewStart - 1000, fetcher: f.candles })
    assert.equal(second.status, 'assessed')
    assert.equal(second.report.challengers['detal-dane'].coverage.ready, true)
    assert.equal(f.capture().arena.rows.find(row => row.id === 'detal-dane').coverage.ready, true)
})

test('po awansie wyświetla w root rzeczywisty wynik nowej wersji głównej', async context => {
    const f = await fixture(context)
    f.ledger('glowny', 10000)
    f.ledger('detal-dane', 10100)
    f.ledger('detal-reakcje', 9800)
    await f.run({ clock: () => f.close + 1000, fetcher: f.candles })
    const path = join(f.root, 'arena', 'stan.json'), state = read(path)
    const winner = state.versions['detal-dane']
    winner.status = 'glowna'
    state.main = { id: winner.id, folder: winner.folder }
    state.versions['detal-reakcje'].compareFrom = next
    write(path, state)
    const result = read(f.resultFile)
    result.mainId = winner.id
    result.outcomes = [{ id: winner.id, outcome: 'awans' }]
    write(f.resultFile, result)

    assert.equal((await f.run({ clock: () => f.reviewStart - 1000 })).status, 'already-assessed')
    const snapshot = f.capture()
    assert.equal(snapshot.arena.main.id, winner.id)
    assert.equal(snapshot.arena.main.returnPct, 1)
    assert.equal(snapshot.livePortfolio.equity, 10100)
    assert.equal(snapshot.arena.rows.some(row => row.id === winner.id), false)
})
