import assert from 'node:assert/strict'
import test from 'node:test'
import { fetchRetailSources } from './intraday-detal-zrodla.mjs'

const augustET = 'As of Aug-19-2026 4:15 PM ET'
const testNow = Date.parse('2026-08-20T13:00:00Z')

function fidelityPayload(timestamp = augustET, rows) {
    return {
        timestamp,
        orders: rows ?? [{ symbol: 'TST', buysPct: 62.5, sellsPct: 37.5, buyOrderTotal: '1,000', sellOrderTotal: '600' }],
    }
}

function fundDetails(date = '08/19/2026', ticker = 'MUZ') {
    return [
        '<div class="fund-details-asof">Data as of <strong>' + date + '</strong></div>',
        '<span class="row-title">NAV</span><span class="row-value up">$11.40</span>',
        '<span class="row-title">Shares Outstanding</span><span class="row-value">240,000</span>',
        '<span class="row-title">Ticker</span><span class="row-value">' + ticker + '</span>',
        '<span class="row-title">CUSIP</span><span class="row-value">88636W486</span>',
        '<span class="qqqy-disclosures">',
        '<span class="row-title">Shares Outstanding</span><span class="row-value">999,999</span>',
    ].join('\n')
}

function webFixture({ fidelity = fidelityPayload(), mu = fundDetails(), nasdaq } = {}) {
    return async (input, options) => {
        const url = String(input)
        if (url.endsWith('/api/tokens')) {
            return Response.json({ csrfToken: 'token-synthetic' }, {
                headers: { 'set-cookie': 'test-session=anonymous; Path=/; Secure' },
            })
        }
        if (url.endsWith('/api/top-orders')) {
            assert.equal(options.method, 'POST')
            assert.equal(options.headers.cookie, 'test-session=anonymous')
            assert.equal(options.headers['x-csrf-token'], 'token-synthetic')
            assert.equal(options.redirect, 'error')
            assert.deepEqual(JSON.parse(options.body), { pageNum: 6 })
            return Response.json(fidelity)
        }
        if (url === 'https://www.defianceetfs.com/muz/') return new Response(mu)
        if (url.includes('/NDAQ/RTAT10.json')) {
            assert.ok(nasdaq, 'Brak klucza powinien pominąć zapytanie RTAT10')
            const params = new URL(url).searchParams
            assert.equal(params.get('api_key'), 'fixture-rtat10')
            assert.equal(params.get('date.gte'), '2026-08-06')
            return nasdaq
        }
        assert.fail('Niespodziewany URL: ' + url)
    }
}

test('publiczny ranking Fidelity i dane jednostek ETF mają osobne znaczniki sesji ET', async () => {
    const [fidelity, nasdaq, defiance] = await fetchRetailSources({ now: testNow, fetcher: webFixture(), nasdaqApiKey: null })
    assert.equal(fidelity.status, 'ok')
    assert.equal(fidelity.asOf, '2026-08-19T20:15:00.000Z')
    assert.equal(fidelity.observedAt, '2026-08-20T13:00:00.000Z')
    assert.equal(fidelity.sessionDate, '2026-08-19')
    assert.equal(fidelity.freshness, 'current')
    assert.deepEqual(fidelity.rows, [{
        symbol: 'TST', rank: 1, buyPct: 62.5, sellPct: 37.5, buyOrders: 1000, sellOrders: 600, sessionDate: '2026-08-19',
    }])
    assert.equal(nasdaq.status, 'unavailable')
    assert.equal(nasdaq.asOf, null)
    assert.deepEqual(nasdaq.rows, [])
    assert.match(nasdaq.error, /NASDAQ_DATA_LINK_API_KEY/)

    assert.equal(defiance.status, 'ok')
    assert.equal(defiance.asOf, '2026-08-19T20:00:00.000Z')
    assert.equal(defiance.observedAt, '2026-08-20T13:00:00.000Z')
    assert.deepEqual(defiance.rows, [{
        symbol: 'MU', fundSymbol: 'MUZ', sharesOutstanding: 240000, nav: 11.4, currency: 'USD', leverage: -2,
        shareBasis: 'CUSIP:88636W486', sessionDate: '2026-08-19',
    }])
})

test('czas zimowy, skrócona sesja, świeżość i odrzucenie raportu z przyszłości', async () => {
    const [fidelity, , defiance] = await fetchRetailSources({
        now: new Date('2026-12-07T21:01:00Z'),
        nasdaqApiKey: null,
        fetcher: webFixture({
            fidelity: fidelityPayload('As of Dec-7-2026 4:15 PM ET'),
            mu: fundDetails('11/27/2026'),
        }),
    })
    assert.equal(fidelity.status, 'unavailable')
    assert.equal(fidelity.asOf, null)
    assert.deepEqual(fidelity.rows, [])
    assert.match(fidelity.error, /późniejsza/)
    assert.equal(defiance.asOf, '2026-11-27T18:00:00.000Z')
    assert.equal(defiance.freshness, 'stale')

    const [winter] = await fetchRetailSources({
        now: new Date('2026-12-07T21:15:01Z'),
        nasdaqApiKey: null,
        fetcher: webFixture({ fidelity: fidelityPayload('As of Dec-7-2026 4:15 PM ET') }),
    })
    assert.equal(winter.asOf, '2026-12-07T21:15:00.000Z')
})

test('niespójny wiersz Fidelity i niewłaściwy fundusz nie udają obserwacji', async () => {
    const [fidelity, , defiance] = await fetchRetailSources({
        now: testNow,
        nasdaqApiKey: null,
        fetcher: webFixture({
            fidelity: fidelityPayload(augustET, [{ ...fidelityPayload().orders[0], buyOrderTotal: '90' }]),
            mu: fundDetails('08/19/2026', 'MUG'),
        }),
    })
    for (const source of [fidelity, defiance]) {
        assert.equal(source.status, 'unavailable')
        assert.equal(source.asOf, null)
        assert.deepEqual(source.rows, [])
    }
})

test('RTAT10 wybiera ostatnią datę i zachowuje skalę danych Nasdaq', async () => {
    const nasdaq = Response.json({
        datatable: {
            columns: ['ticker', 'date', 'sentiment', 'activity'].map(name => ({ name })),
            data: [['MU', '2026-08-18', 24, 0.011], ['ZZZ', '2026-08-19', -14, 0.026]],
        },
    })
    const [, result] = await fetchRetailSources({ now: testNow, fetcher: webFixture({ nasdaq }), nasdaqApiKey: 'fixture-rtat10' })
    assert.equal(result.status, 'ok')
    assert.equal(result.asOf, '2026-08-20T03:59:59.999Z')
    assert.deepEqual(result.rows, [{
        symbol: 'ZZZ', retailActivity: 0.026, retailSentiment: -14, sessionDate: '2026-08-19',
    }])
})

test('czas obserwacji pochodzi z końca odczytu', async () => {
    let now = testNow
    const mockFetch = webFixture()
    const fetcher = async (url, options) => {
        const result = await mockFetch(url, options)
        if (String(url).endsWith('/api/top-orders')) {
            return { ok: true, async json() {
                const payload = await result.json()
                now = testNow + 20
                return payload
            } }
        }
        return result
    }
    const [fidelity] = await fetchRetailSources({ fetcher, now: () => now, nasdaqApiKey: null })
    assert.equal(fidelity.status, 'ok')
    assert.equal(fidelity.observedAt, '2026-08-20T13:00:00.020Z')
})

test('błędy odczytu nie ujawniają klucza Nasdaq', async () => {
    const apiKey = 'fixture-rtat10'
    const fetcher = async (url, options) => {
        if (url.includes('/NDAQ/RTAT10.json')) throw new Error('Wewnętrzny błąd odczytu ' + url)
        return webFixture()(url, options)
    }
    const [, nasdaq] = await fetchRetailSources({ now: testNow, fetcher, nasdaqApiKey: apiKey })
    assert.equal(nasdaq.status, 'unavailable')
    assert.match(nasdaq.error, /Nie udało się pobrać/)
    assert.ok(!JSON.stringify(nasdaq).includes(apiKey))
})

if (process.argv.includes('--live')) {
    test('publiczne Fidelity i Defiance odpowiadają bez logowania', async () => {
        const start = Date.now()
        const sources = await fetchRetailSources({ nasdaqApiKey: null })
        const end = Date.now()
        for (const source of sources) {
            assert.ok(start <= Date.parse(source.observedAt) && Date.parse(source.observedAt) <= end)
            if (source.status === 'ok') assert.ok(Date.parse(source.asOf) <= Date.parse(source.observedAt))
        }
        const [fidelity, nasdaq, defiance] = sources
        assert.equal(fidelity.status, 'ok', fidelity.error)
        assert.ok(fidelity.rows.length > 0 && fidelity.rows.length <= 6)
        assert.equal(defiance.status, 'ok', defiance.error)
        assert.ok(defiance.rows.some(row => row.symbol === 'MU' && row.sharesOutstanding > 0 && row.nav > 0))
        assert.ok(nasdaq.status === 'ok' || nasdaq.error)
        for (const { source, status, asOf, observedAt, rows, error } of sources) {
            console.log(source, status, asOf, observedAt, rows.length, error ?? '')
        }
    })
}

