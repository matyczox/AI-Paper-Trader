import assert from 'node:assert/strict'
import { test } from 'node:test'

import { fetchPositioningSources } from './intraday-detal-rynek.mjs'

const now = new Date('2026-11-23T16:00:00Z')
const header = 'quantity,underlying,symbol,actype,porc,exchange,actdate,contractDate'
const csv = (...lines) => [header, ...lines].join('\r\n')
const daily = (...days) => ['Daily OCC Contract Volume - November 2026',
    'Date,Equity,Index/Others,Debt,Futures,OCC Total',
    ...days.map(day => day + ',"98,928,710","10,774,414","0","552,981","110,256,105",'),
    'Nov Total,"98,928,710","10,774,414","0","552,981","110,256,105",',
].join('\r\n')
const cftcRecord = {
    cftc_contract_market_code: '209742', report_date_as_yyyy_mm_dd: '2026-11-17T00:00:00.000',
    open_interest_all: '296423',
    dealer_positions_long_all: '46518', dealer_positions_short_all: '136196', dealer_positions_spread_all: '8749',
    asset_mgr_positions_long: '112461', asset_mgr_positions_short: '29561', asset_mgr_positions_spread: '5305',
    lev_money_positions_long: '53394', lev_money_positions_short: '64322', lev_money_positions_spread: '8838',
}
const expiryRows = {
    '20261120': csv('6,MU,MU,C,C,CBOE,11/20/2026,11/20/2026', '4,MU,MU,M,C,CBOE,11/20/2026,11/20/2026',
        '0,MU,2MU,F,P,ISE,11/20/2026,11/20/2026'),
    '20261127': csv('8,MU,MU,C,P,CBOE,11/20/2026,11/27/2026', '2,MU,MU,M,P,CBOE,11/20/2026,11/27/2026'),
}

function stub({ expiry = expiryRows, reportDate = '20261120', record = cftcRecord, stats = () => daily('11/23/2026', '11/20/2026') } = {}) {
    const calls = []
    async function fetcher(url, options) {
        const request = new URL(url)
        calls.push(request)
        assert.equal(options.signal.aborted, false)
        assert.equal(options.redirect, 'error')
        if (request.pathname === '/daily-volume-statistics') return new Response(stats(request.searchParams.get('reportDate')))
        if (request.pathname === '/volume-query') {
            const query = request.searchParams
            assert.equal(query.get('reportDate'), reportDate)
            assert.equal(query.get('symbol'), 'MU')
            assert.equal(query.get('accountType'), 'ALL')
            assert.equal(query.get('productKind'), 'OSTK')
            assert.equal(query.get('porc'), 'BOTH')
            const body = expiry[query.get('contractDt')] ?? 'No record(s) found'
            return body instanceof Response ? body : new Response(body)
        }
        assert.equal(request.pathname, '/resource/gpe5-46if.json')
        assert.equal(request.searchParams.get('cftc_contract_market_code'), '209742')
        assert.equal(request.searchParams.get('$limit'), '1')
        return new Response(JSON.stringify([record]), { headers: { 'last-modified': 'Fri, 20 Nov 2026 20:30:08 GMT' } })
    }
    return { fetcher, calls }
}

test('counts all account sides as contracts across exactly eight DTE dates on the last completed OCC session', async () => {
    const { fetcher, calls } = stub()
    const [options, cftc] = await fetchPositioningSources({ now, fetcher })
    assert.equal(options.status, 'ok')
    assert.equal(options.source, 'occ_options_mu_0_7d')
    assert.equal(options.sessionDate, '2026-11-20')
    assert.equal(options.asOf, '2026-11-20T21:00:00.000Z')
    assert.equal(options.observedAt, now.toISOString())
    assert.equal(options.publishedAt, null)
    assert.equal(options.delayMinutes, 4020)
    assert.deepEqual(options.rows, [{
        symbol: 'MU', scope: 'equity_options', minDte: 0, maxDte: 7,
        expirations: ['2026-11-20', '2026-11-27'], reportedExchanges: ['CBOE', 'ISE'],
        noRecordDates: ['2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26'],
        callVolume: 5, putVolume: 5, grossVolume: 10, volumeUnit: 'contracts', openInterest: null,
    }])
    assert.equal(calls.length, 10)
    assert.equal(cftc.status, 'ok')
    assert.equal(cftc.sessionDate, '2026-11-17')
    assert.equal(cftc.positionDate, '2026-11-17')
    assert.equal(cftc.asOf, '2026-11-18T04:59:59.999Z')
    assert.equal(cftc.datasetModifiedAt, '2026-11-20T20:30:08.000Z')
    assert.equal(cftc.publishedAt, null)
    assert.equal(cftc.rows[0].symbol, 'NQ')
    assert.equal(cftc.rows[0].scope, 'index_futures')
    assert.equal(cftc.rows[0].openInterest, 296423)
    assert.deepEqual(cftc.rows[0].leveragedFunds, { long: 53394, short: 64322, spreading: 8838 })
})

test('uses the confirmed preceding month report until the new session report is published', async () => {
    const current = new Date('2026-12-01T22:00:00Z')
    const fake = stub({
        stats: date => date === '20261201' ? 'Report is not available.' : daily('11/30/2026', '11/27/2026'),
        reportDate: '20261130',
        expiry: { '20261204': csv('2,MU,MU,C,C,CBOE,11/30/2026,12/04/2026') },
    })
    const [options] = await fetchPositioningSources({ now: current, fetcher: fake.fetcher })
    assert.equal(options.status, 'ok')
    assert.equal(options.sessionDate, '2026-11-30')
    assert.equal(options.asOf, '2026-11-30T21:00:00.000Z')
    assert.deepEqual(fake.calls.filter(r => r.pathname === '/daily-volume-statistics').map(r => r.searchParams.get('reportDate')),
        ['20261201', '20261130'])
    const [missing] = await fetchPositioningSources({ now: current, ...stub({ stats: () => daily('11/20/2026') }) })
    assert.equal(missing.status, 'unavailable')
    assert.equal(missing.sessionDate, null)
    assert.match(missing.error, /potwierdzonej daty/)
})

test('distinguishes a reported zero quantity from a report with no observations', async () => {
    const [zero] = await fetchPositioningSources({
        now, ...stub({ expiry: { '20261120': csv('0,MU,MU,C,C,CBOE,11/20/2026,11/20/2026') } }),
    })
    assert.equal(zero.status, 'ok')
    assert.equal(zero.rows[0].grossVolume, 0)
    const [missing] = await fetchPositioningSources({ now, ...stub({ expiry: {} }) })
    assert.equal(missing.status, 'unavailable')
    assert.equal(missing.asOf, null)
    assert.deepEqual(missing.rows, [])
})

test('rejects wrong session dates, odd sides, duplicates, and oversized or failed reads without contaminating CFTC', async () => {
    const badBodies = [
        csv('2,MU,MU,C,C,CBOE,11/19/2026,11/20/2026'),
        csv('2,MU,MU,C,C,CBOE,11/20/2026,11/23/2026'),
        csv('1,MU,MU,C,C,CBOE,11/20/2026,11/20/2026'),
        csv(...Array(2).fill('2,MU,MU,C,C,CBOE,11/20/2026,11/20/2026')),
        new Response('x'.repeat(65_537)),
        new Response('unavailable', { status: 503 }),
    ]
    for (const body of badBodies) {
        const [options, cftc] = await fetchPositioningSources({ now, ...stub({ expiry: { ...expiryRows, '20261120': body } }) })
        assert.equal(options.status, 'unavailable')
        assert.equal(options.sessionDate, null)
        assert.deepEqual(options.rows, [])
        assert.equal(cftc.status, 'ok')
    }
})

test('rejects missing CFTC fields, a different contract, and a date beyond the reference', async () => {
    for (const record of [
        { ...cftcRecord, lev_money_positions_short: null },
        { ...cftcRecord, cftc_contract_market_code: '209747' },
        { ...cftcRecord, report_date_as_yyyy_mm_dd: '2026-11-24T00:00:00.000' },
    ]) {
        const [options, cftc] = await fetchPositioningSources({ now, ...stub({ record }) })
        assert.equal(options.status, 'ok')
        assert.equal(cftc.status, 'unavailable')
        assert.equal(cftc.sessionDate, null)
        assert.equal(cftc.asOf, null)
        assert.deepEqual(cftc.rows, [])
    }
})

