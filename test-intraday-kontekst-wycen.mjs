import assert from 'node:assert/strict'
import { createIntradayEngine } from './intraday-engine.mjs'
import { modelDecision } from './intraday-modele.mjs'
import { closeSession, packOf, readValuations, reconcile, storeDecision } from './portfel-intraday.mjs'
import { valuationObservers, valuationSymbols } from './intraday-pakiet-wycen.mjs'
import { isWeekday, nextDay, regularOpen } from './sesje.mjs'

const day = '2026-11-23'
const next = '2026-11-24'
const minute = 60_000
const opening = regularOpen(day)
const cursor = opening + 10 * minute
const capture = cursor + 30_000
const iso = time => new Date(time).toISOString()
const indices = ['SPY', 'QQQ', 'SMH', '^VIX', '^VXN']
const assets = [...valuationSymbols, ...indices, '^KS11']
const dates = []
for (let day = '2026-08-03'; day <= '2026-11-20'; day = nextDay(day)) {
    if (isWeekday(day)) dates.push(day)
}
const priceRow = price => ({ open: price, high: price, low: price, close: price, volume: 1_000 })
const history = Object.fromEntries(assets.map(symbol => {
    const currency = symbol.endsWith('.KS') || symbol === '^KS11' ? 'KRW' : 'USD'
    const scale = currency === 'KRW' ? 800 : 1
    const bars = dates.map(date => ({ date, ...priceRow(100 * scale) }))
    return [symbol, { currency, bars, splits: [], source: 'https://example.com/daily/' + symbol }]
}))
const source = Object.fromEntries(assets.map(symbol => [symbol, {
    splits: {},
    byDay: { [day]: [100, 120, 2_400].map((price, index) => ({ at: opening + index * 5 * minute, ...priceRow(price) })) },
}]))
const forecast = (symbol, observedAt, eps, revenueAvg) => {
    const currency = symbol.endsWith('.KS') ? 'KRW' : 'USD'
    return { symbol, observedAt, currency, source: 'https://example.com/consensus/' + symbol, mode: 'skorygowany EPS',
        periods: [{ period: 'Current Year (2027)', annual: true, current: eps, revenueAvg, revenueCurrency: currency }] }
}
const estimates = symbol => [
    forecast(symbol, '2026-11-13T19:00:00Z', symbol.endsWith('.KS') ? 3_500 : 4, 80e9),
    forecast(symbol, iso(cursor - minute), symbol.endsWith('.KS') ? 4_000 : 6, 100e9),
    forecast(symbol, iso(cursor + 15_000), 2_400, 999e9),
]
const consensusHistory = Object.fromEntries(['NVDA', 'AMD', ...valuationObservers].map(symbol => [symbol, { estimates: estimates(symbol), quarters: [] }]))
const engine = createIntradayEngine({ source, history, calendar: [day, next], live: true, sessionClose: closeSession })
const book = { engine: engine.newState(), wake: [] }

reconcile(book, engine, source, cursor)
assert.equal(book.engine.seen, 2)
const packet = packOf(engine, book.engine, capture, { source, history, consensusHistory }, book)
assert.deepEqual(Object.keys(packet.valuations).sort(), [...valuationSymbols].sort())
assert.equal(packet.valuations.NVDA.price, 120)
assert.equal(packet.valuations.NVDA.priceAt, iso(cursor))
assert.equal(packet.valuations.NVDA.estimateAt, iso(cursor - minute))
assert.equal(packet.valuations.NVDA.fy1.pe, 20)
assert.equal(packet.valuations.NVDA.fy1.revisions[7].eps.pct, 50)
assert.equal(packet.valuations.NVDA.fy1.revisions[7].revenue.pct, 25)
assert.equal(packet.valuations.NVDA.priceWindows[7].pct, 20)
assert.equal(packet.valuations['005930.KS'].fy1.pe, 20)
assert.equal(packet.valuations['005930.KS'].currency, 'KRW')
assert.equal(packet.valuations['005930.KS'].scope, 'observation')
assert.ok(packet.evidenceIds.includes('valuation:NVDA'))
assert.ok(packet.evidenceIds.includes('valuation:005930.KS'))
assert.ok(!packet.evidenceIds.includes('valuation:MU'))
assert.ok(!packet.stocks.some(stock => valuationObservers.includes(stock.id)))

const seen = []
const output = await modelDecision(engine, book.engine, packet, { invoke: async (role, prompt) => {
    seen.push(role)
    if (seen.length === 1) {
        const sol = JSON.parse(prompt.split('\n\nPakiet JSON (ceny w USD)\n')[1])
        assert.deepEqual(sol.valuations, packet.valuations)
        return { reply: { questions: [{ id: 'NVDA', question: 'Które rewizje wspierają zmianę kursu?' }] }, thread: 'sol-1' }
    }
    if (role === 'luna') {
        const luna = JSON.parse(prompt.slice(prompt.indexOf('\n{') + 1))
        assert.deepEqual(Object.keys(luna.valuations).sort(), ['NVDA', ...valuationObservers].sort())
        assert.deepEqual(luna.valuations.NVDA, packet.valuations.NVDA)
        assert.ok(luna.evidenceIds.includes('valuation:NVDA'))
        assert.ok(luna.evidenceIds.includes('valuation:000660.KS'))
        assert.ok(!luna.evidenceIds.includes('valuation:AMD'))
        return { model: 'gpt-6-luna', reasoningEffort: 'max', thread: 'luna-1',
            reply: { assessment: 'Rewizja roczna na tym samym okresie.', sourceIds: ['valuation:NVDA', 'valuation:000660.KS'] } }
    }
    assert.ok(prompt.includes('Rewizja roczna na tym samym okresie.'))
    return { thread: 'sol-2', reply: { mode: 'watch', next: 'next', notes: 'test', wake: [], actions: [],
        evidence: ['valuation:NVDA'], usedResearch: ['NVDA'] } }
} })
assert.deepEqual(seen, ['sol', 'luna', 'sol'])
const decision = storeDecision(book, engine, packet, output, capture)
assert.deepEqual(decision.decision.evidence, ['valuation:NVDA'])
assert.equal(decision.decision.research[0].used, true)
assert.equal(book.engine.orders.length, 0)

let refreshed = 0
const cli = {
    clock: () => new Date(capture),
    openJournal: () => ({ histories: () => consensusHistory, async refresh(now, options) {
        assert.equal(now.toISOString(), iso(capture))
        assert.equal(options.force, true)
        refreshed++
        return { covered: 4, errors: {} }
    } }),
    loadMarket: async symbols => {
        assert.deepEqual(symbols, symbols.length===1 ? ['NVDA'] : valuationSymbols)
        return { data: { ...history, GEV: undefined }, errors: { GEV: 'Brak notowania w teście' } }
    },
}
const preview = await readValuations(['nvda'], cli)
assert.equal(refreshed, 0)
assert.equal(preview.symbol, 'NVDA')
assert.equal(preview.valuation.price, 100)
const refresh = await readValuations(['--odswiez'], cli)
assert.equal(refreshed, 1)
assert.equal(refresh.refresh.covered, 4)
assert.equal(refresh.sourceErrors.GEV, 'Brak notowania w teście')
assert.equal(refresh.valuations.GEV.price, null)
await assert.rejects(readValuations(['--wykres'], cli), /poza zakresem/)
await assert.rejects(readValuations(['NVDA', 'AMD'], cli), /Składnia/)
console.log('Wyceny w pakiecie Sol i Luna · zamknięta świeca, odcięcie prognoz, zakres dowodów, zapis i osobny podgląd.')
