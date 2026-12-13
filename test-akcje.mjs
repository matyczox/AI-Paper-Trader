import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkSymbol, encodePanel } from './papier.mjs'
import { decisionContext } from './odczyt.mjs'
import { traded } from './intraday-feed.mjs'

test('Akcje i benchmarki przechodzą walidację, pary walutowe są odrzucane', () => {
    for (const id of [...traded, '005930.KS', 'BRK-B', 'SPY', '^KS11']) checkSymbol(id)
    for (const id of ['BTC-USD', 'ETH-EUR', 'SOL-USDT', 'EURUSD=X']) {
        assert.throws(() => checkSymbol(id), /akcje/)
    }
})

test('Starszy raport zachowuje dane spółki bez wycofanych źródeł w panelu i kontekście AI', () => {
    const report = { hyperliquid: {}, prediction: [], perps: {}, research: {
        MU: { capital: { ownership: { label: '<SEC>' }, perp: { funding: 1 } } }
    }}
    const encoded = encodePanel(report)
    assert.ok(!encoded.includes('<'))
    assert.deepEqual(JSON.parse(encoded), { research: { MU: { capital: { ownership: { label: '<SEC>' } } } } })
    const context = decisionContext({}, report, 0)
    assert.equal(context.capital.MU.ownership.label, '<SEC>')
    assert.ok(!('perp' in context.capital.MU))
    for (const key of ['hyperliquid', 'perps', 'prediction']) assert.ok(!(key in context))
    assert.equal(report.research.MU.capital.perp.funding, 1)
})
