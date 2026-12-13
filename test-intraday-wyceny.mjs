import assert from 'node:assert/strict'
import { calculateValuation, valuationForModel } from './intraday-wyceny.mjs'

const asOf = '2026-11-24T17:40:00Z'
const at = (date, time = '17:00:00') => date + 'T' + time + 'Z'
const fy = (period, current, revenueAvg, extra = {}) =>
    ({ period, annual: true, current, revenueAvg, revenueCurrency: 'USD', ...extra })
const currentPeriod = fy('Current Year (2027)', 8, 125e9, { history: { 7: 6, 30: 5, 60: 4, 90: 4 } })
const nextPeriod = fy('Next Year (2028)', 10, 150e9, { history: { 7: 8, 30: 8, 60: 7, 90: 6 } })
const estimate = (observedAt, periods, extra = {}) => ({
    symbol: 'NVDA', observedAt, source: 'https://finance.yahoo.com/quote/NVDA/analysis/', currency: 'USD',
    mode: 'skorygowany EPS', periods, ...extra,
})
const consensus = estimate(at('2026-11-24', '17:39:00'), [currentPeriod, nextPeriod])
const pricesFor = (date, price, extra = {}) => ({ at: at(date, '16:00:00'), price, currency: 'USD', ...extra })
const quote = pricesFor('2026-11-24', 160, { at: at('2026-11-24', '17:35:00') })
const prices = [
    pricesFor('2026-11-24', 9999, { at: at('2026-11-24', '17:45:00') }),
    pricesFor('2026-11-17', 1000, { observedAt: at('2026-11-25') }),
    pricesFor('2026-11-17', 120), pricesFor('2026-10-23', 100),
    pricesFor('2026-09-25', 80), pricesFor('2026-08-26', 64),
]
const history = [
    estimate(at('2026-11-25'), [fy('Current Year (2027)', 999, 1000e9)]),
    estimate(at('2026-11-21'), [fy('Current Year (2027)', 7, 115e9)]),
    estimate(at('2026-11-17'), [fy('Current Year (2026)', 990, 900e9), fy('Next Year (2027)', 5, 100e9)]),
    estimate(at('2026-10-23'), [fy('Next Year (2027)', 4, 90e9)]),
    estimate(at('2026-09-25'), [fy('Next Year (2027)', 3, 80e9)]),
    estimate(at('2026-08-26'), [fy('Next Year (2027)', 2, 70e9)]),
]
const options = { symbol: 'NVDA', asOf, quote, consensus, history, prices }
const calculate = overrides => calculateValuation({ ...options, ...overrides })
const find = (valuation, id = 'FY:2027') => valuation.periods.find(period => period.id === id)

{
    const result = calculate()
    assert.equal(result.quote.price, 160)
    assert.equal(result.forwardPE.fy1.value, 20)
    assert.equal(result.forwardPE.fy2.value, 16)
    assert.equal(result.forwardPE.ntm.status, 'four-future-quarters-missing')
    assert.deepEqual(result.forwardPE.fy1.periods, ['FY:2027'])
    const windows = find(result).revisions
    assert.equal(windows[7].eps.at, '2026-11-17T17:00:00.000Z')
    assert.equal(windows[7].price.at, '2026-11-17T16:00:00.000Z')
    assert.equal(windows[7].eps.pct, 60)
    assert.equal(windows[7].eps.change, 3)
    assert.equal(windows[7].revenue.pct, 25)
    assert.equal(windows[7].providerEps.pct, 33.3333333333)
    assert.equal(windows[7].providerEps.targetAt, '2026-11-17T17:39:00.000Z')
    assert.equal(windows[7].price.pct, 33.3333333333)
    assert.equal(windows[30].price.pct, 60)
    assert.equal(windows[60].price.pct, 100)
    assert.equal(windows[90].price.pct, 150)
    assert.equal(find(result, 'FY:2028').revisions[7].revenue.status, 'period-history-missing')
    assert.ok(result.observations.every(item => Date.parse(item.at) < Date.parse(asOf)))
    assert.equal(result.observations.at(-1).at, '2026-11-21T17:00:00.000Z')
}

{
    const loss = fy('Current Year (2027)', -1, null, { history: { 7: -2 } })
    const result = calculate({ consensus: estimate(consensus.observedAt, [loss]) })
    assert.equal(result.forwardPE.fy1.value, null)
    assert.equal(result.forwardPE.fy1.status, 'eps-nonpositive')
    assert.equal(find(result).revisions[7].eps.change, -6)
    assert.equal(find(result).revisions[7].eps.pct, null)
    assert.equal(find(result).revisions[7].providerEps.change, 1)
    assert.equal(find(result).revisions[7].providerEps.pct, null)
    assert.equal(find(result).revisions[7].revenue.status, 'revenue-missing')
    const negativeBase = estimate(history[2].observedAt, [fy('Next Year (2027)', -2, 1)])
    assert.equal(find(calculate({ history: [negativeBase] })).revisions[7].eps.pct, null)
}

{
    const other = estimate(history[2].observedAt, [fy('Next Year (2027)', 4, 50e9, { revenueCurrency: 'EUR' })], { mode: 'GAAP EPS' })
    const result = calculate({ history: [other] })
    assert.equal(find(result).revisions[7].eps.status, 'eps-mode-mismatch')
    assert.equal(find(result).revisions[7].revenue.status, 'currency-mismatch')
    const noCurrency = estimate(consensus.observedAt, [currentPeriod], { currency: null })
    assert.equal(calculate({ consensus: noCurrency }).forwardPE.fy1.status, 'currency-missing')
    assert.equal(calculate({ quote: { ...quote, currency: 'KRW' } }).forwardPE.fy1.status, 'currency-mismatch')
    const wrongEnd = estimate(history[2].observedAt, [fy('Next Year (2027)', 4, 50e9, { endDate: '2027-09-30' })])
    const rightEnd = estimate(consensus.observedAt, [fy('Current Year (2027)', 8, 125e9, { endDate: '2027-01-31' })])
    assert.equal(find(calculate({ consensus: rightEnd, history: [wrongEnd] })).revisions[7].eps.status, 'period-history-missing')
}

{
    const gap = find(calculate({ history: [history[3]], prices: [prices[3]] })).revisions[7]
    assert.equal(gap.eps.status, 'estimate-history-gap')
    assert.equal(gap.revenue.status, 'estimate-history-gap')
    assert.equal(gap.price.status, 'price-history-gap')
    assert.equal(gap.providerEps.status, 'ok')
    const recent = calculate({ history: [history[1]] })
    assert.equal(find(recent).revisions[7].revenue.status, 'estimate-history-missing')
    assert.equal(find(recent).firstComparable.revenue.from, 115e9)
    assert.equal(find(recent).firstComparable.revenue.at, '2026-11-21T17:00:00.000Z')
    assert.equal(valuationForModel(recent).fy1.firstObserved.revenue.at, '2026-11-21T17:00:00.000Z')
}

{
    const splits = [{ date: '2026-11-20', factor: 8 }]
    const blocked = calculate({ splits })
    assert.equal(blocked.forwardPE.fy1.value, 20)
    assert.equal(find(blocked).revisions[7].eps.status, 'share-basis-mismatch')
    assert.equal(find(blocked).revisions[7].providerEps.status, 'share-basis-mismatch')
    assert.equal(find(blocked).revisions[7].price.status, 'share-basis-mismatch')
    assert.equal(find(blocked).revisions[7].revenue.status, 'ok')
    const uncertain = { ...consensus, basisWarning: '8:1', basis: 'split-8' }
    assert.equal(calculate({ splits, consensus: uncertain }).forwardPE.fy1.status, 'share-basis-mismatch')
    const verified = calculate({ splits, quote: { ...quote, basis: 'split-8' }, consensus: uncertain })
    assert.equal(verified.forwardPE.fy1.value, 20)
    assert.equal(find(verified).revisions[7].providerEps.status, 'share-basis-mismatch')
    assert.equal(find(verified).revisions[7].eps.status, 'share-basis-mismatch')
    const adjusted = calculate({ splits, quote: { ...quote, basis: 'split-8' }, prices: prices.map(row => ({ ...row, basis: 'split-8' })) })
    assert.equal(adjusted.priceWindows[7].status, 'ok')
    assert.equal(calculate({ splits: [{ date: '2026-11-25', factor: 8 }] }).priceWindows[7].status, 'ok')
}

{
    const q = (endDate, current) => ({ endDate, current, annual: false })
    const ntmConsensus = estimate(consensus.observedAt, [
        q('2026-10-31', 50), q('2027-01-31', 3), q('2027-04-30', 4),
        q('2027-07-31', 5), q('2027-10-31', 8),
    ], { source: 'https://api.nasdaq.com/estimates', mode: 'EPS Nasdaq' })
    const result = calculate({ ntmConsensus })
    assert.equal(result.forwardPE.ntm.value, 8)
    assert.equal(result.forwardPE.ntm.eps, 20)
    assert.equal(result.forwardPE.ntm.source, ntmConsensus.source)
    assert.deepEqual(result.forwardPE.ntm.periods, ['Q:2027-01', 'Q:2027-04', 'Q:2027-07', 'Q:2027-10'])
    for (const invalid of [
        { ...ntmConsensus, observedAt: at('2026-11-25') },
        { ...ntmConsensus, periods: ntmConsensus.periods.filter(row => row.endDate !== '2027-04-30') },
        { ...ntmConsensus, periods: [...ntmConsensus.periods, q('2027-04-30', 5)] },
        { ...ntmConsensus, periods: [...ntmConsensus.periods, { annual: false, endMonth: '2026-11', current: 3 }] },
    ]) assert.equal(calculate({ ntmConsensus: invalid }).forwardPE.ntm.status, 'four-future-quarters-missing')
}

{
    const missing = calculate({ quote: { ...quote, at: at('2026-11-24', '17:41:00') }, prices: [], consensus: null, history: [] })
    assert.equal(missing.status, 'partial')
    assert.equal(missing.quote, null)
    assert.equal(missing.consensus, null)
    const old = calculate({ quote: prices[3], consensus: history[3], history: [], prices: [] })
    assert.equal(old.status, 'stale')
    assert.equal(old.quote.stale, true)
    assert.equal(old.consensus.stale, true)
    for (const invalid of ['2026-02-30T12:00:00Z', '2026-11-24', '2026-11-24T17:40:00', 1795532400]) {
        assert.throws(() => calculate({ asOf: invalid }), /czasu odcięcia/)
    }
    const korean = calculate({ symbol: '005930.KS', consensus: estimate(consensus.observedAt, [currentPeriod], { symbol: '005930.KS', currency: 'KRW' }),
        quote: { ...quote, price: 80_000, currency: 'KRW' }, history: [], prices: [] })
    assert.equal(korean.forwardPE.fy1.value, 10_000)
}

{
    const all = history.slice(2).map(snapshot => ({ ...snapshot,
        periods: [...snapshot.periods, fy('Next Year (2028)', 7, 120e9)] }))
    const result = valuationForModel(calculate({ history: all }))
    assert.equal(result.fy1.pe, 20)
    assert.equal(result.fy1.revisions[7].providerEps.pct, 33.3333333333)
    assert.equal(result.providerPriceWindows[7].pct, 33.3333333333)
    assert.equal(result.fy1.revisions[7].revenue.pct, 25)
    const bytes = Buffer.byteLength(JSON.stringify(Object.fromEntries(Array.from({ length: 15 }, (_, i) => ['T' + i, result]))))
    assert.ok(bytes < 33_000, 'Pakiet 15 spółek: ' + bytes + ' B')
}
{
    const priorEPS = estimate(at('2026-11-17'), [fy('Next Year (2027)', 5, null)])
    const priorRevenue = estimate(at('2026-11-16'), [fy('Next Year (2027)', 3, 100e9)])
    const olderEPS = estimate(at('2026-11-15'), [fy('Next Year (2027)', 2, null)])
    const alternative = estimate(at('2026-11-17', '17:10:00'), [fy('Next Year (2027)', 99, 4e9)], { source: 'https://example.com/fallback' })
    const result = calculate({ history: [priorEPS, priorRevenue, olderEPS, alternative] })
    const year = find(result)
    assert.equal(year.revisions[7].eps.at, '2026-11-17T17:00:00.000Z')
    assert.equal(year.revisions[7].eps.pct, 60)
    assert.equal(year.revisions[7].revenue.at, '2026-11-16T17:00:00.000Z')
    assert.equal(year.revisions[7].revenue.pct, 25)
    assert.equal(year.firstComparable.eps.at, '2026-11-15T17:00:00.000Z')
    assert.equal(year.firstComparable.revenue.at, '2026-11-16T17:00:00.000Z')
    assert.equal(valuationForModel(result).fy1.revisions[7].revenue.at, '2026-11-16T17:00:00.000Z')
    const noComparable = find(calculate({ history: [alternative] }))
    assert.equal(noComparable.revisions[7].eps.status, 'estimate-source-mismatch')
    assert.equal(noComparable.revisions[7].revenue.status, 'estimate-source-mismatch')
    assert.deepEqual(noComparable.firstComparable, {})
}

{
    const friday = pricesFor('2026-11-20', 100, { at: at('2026-11-20', '21:00:00') })
    const sunday = estimate(at('2026-11-22'), [currentPeriod])
    const saturday = estimate(at('2026-11-21'), [fy('Current Year (2027)', 7, 100e9)])
    const result = calculate({ asOf: sunday.observedAt, quote: friday, prices: [], consensus: sunday, history: [saturday] })
    const previous = find(result).firstComparable.revenue
    assert.equal(previous.price.status, 'no-new-market-price')
    assert.equal(previous.price.at, '2026-11-20T21:00:00.000Z')
    assert.equal(previous.priceAt, previous.price.at)
    assert.equal(previous.pct, 25)
}
{
    const current = estimate(at('2026-11-24', '17:30:00'), [currentPeriod])
    const epsOnly = estimate(at('2026-11-17'), [fy('Next Year (2027)', 5, null)])
    const withRevenue = estimate(at('2026-11-16'), [fy('Next Year (2027)', 4, 100e9)])
    const points = [pricesFor('2026-11-24', 150, { at: at('2026-11-24', '17:25:00') }),
        pricesFor('2026-11-17', 120), pricesFor('2026-11-16', 100)]
    const result = calculate({ consensus: current, history: [epsOnly, withRevenue], prices: points })
    const row = find(result).revisions[7]
    const epsPrice = result.archivePriceWindows[row.eps.at]
    const revenuePrice = result.archivePriceWindows[row.revenue.at]
    assert.equal(epsPrice.pct, 25)
    assert.equal(epsPrice.at, '2026-11-17T16:00:00.000Z')
    assert.equal(revenuePrice.pct, 50)
    assert.equal(revenuePrice.at, '2026-11-16T16:00:00.000Z')
    assert.equal(revenuePrice.endAt, '2026-11-24T17:25:00.000Z')
    const packet = valuationForModel(result)
    const compact = packet.fy1.revisions[7]
    assert.equal(packet.priceWindows[7].pct, 33.3333333333)
    assert.equal(packet.archivePriceAt, revenuePrice.endAt)
    assert.equal(packet.archivePrices[compact.priceIndex].pct, 25)
    assert.equal(packet.archivePrices[compact.revenue.priceIndex].pct, 50)
}

{
    const archive = (date, eps, revenue) => estimate(at(date), [fy('Current Year (2027)', eps, revenue)])
    const snapshots = [archive('2026-11-23', 8, 125e9), archive('2026-11-22', 10, 140e9),
        archive('2026-11-21', 8, 125e9), archive('2026-11-17', 8, 125e9)]
    const points = [pricesFor('2026-11-23', 132), pricesFor('2026-11-20', 110), pricesFor('2026-11-17', 100)]
    const result = calculate({ history: snapshots, prices: points })
    assert.equal(find(result).revisions[7].eps.pct, 0)
    assert.equal(find(result).revisions[7].revenue.pct, 0)
    const { eps, revenue } = valuationForModel(result).fy1.lastRevision
    assert.equal(eps.fromAt, '2026-11-22T17:00:00.000Z')
    assert.equal(eps.toAt, '2026-11-23T17:00:00.000Z')
    assert.equal(eps.from, 10)
    assert.equal(eps.to, 8)
    assert.equal(eps.pct, -20)
    assert.equal(revenue.pct, -10.7142857143)
    assert.deepEqual(eps.price, { fromAt: '2026-11-20T16:00:00.000Z', toAt: '2026-11-23T16:00:00.000Z', pct: 20 })
}
console.log('Wyceny i rewizje · poprawne ceny, daty, okresy fiskalne, waluty, splity, braki, NTM i pakiet modelu.')
