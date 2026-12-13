import { isWeekday, regularClose } from './sesje.mjs'

const fidelityBase = 'https://digital.fidelity.com/prgw/digital/research'
const fidelityUrl = fidelityBase + '/src/overview'
const defianceUrl = 'https://www.defianceetfs.com/muz/'
const nasdaqUrl = 'https://data.nasdaq.com/databases/RTAT/documentation'
const nasdaqDataUrl = 'https://data.nasdaq.com/api/v3/datatables/NDAQ/RTAT10.json'
const dayMs = 86_400_000

const fidelity = {
    source: 'fidelity',
    url: fidelityUrl,
    dataUrl: fidelityBase + '/api/top-orders',
    frequency: 'daily',
    asOfKind: 'provider-timestamp',
    coverage: 'Publiczny ranking do 6 walorów według łącznej liczby zleceń klientów Fidelity. Brak symbolu oznacza brak obserwacji.',
    methodology: 'Liczba zleceń i ich proporcja kupno/sprzedaż w publicznym raporcie Fidelity, bez wag według wielkości zlecenia lub liczby inwestorów.',
    timing: 'Znacznik czasu raportu dostawcy w ET. Wersja publiczna ma opóźnienie i podaje dostęp do danych śródsesyjnych po zalogowaniu.',
}
const defiance = {
    source: 'defiance-muz',
    url: defianceUrl,
    fundSymbol: 'MUZ',
    frequency: 'daily',
    asOfKind: 'session-close',
    coverage: 'MU przez jeden fundusz, Defiance Daily Target 2X Short MU ETF (MUZ), z dziennym celem −2×. Brak rozbicia po rodzaju inwestora.',
    methodology: 'Opublikowane jednostki w obiegu i NAV w USD z tej samej migawki emitenta. CUSIP identyfikuje serię, lecz nie potwierdza pełnej historii splitów.',
    timing: 'Data z sekcji Fund Details. AsOf oznacza koniec sesji wyceny w ET, a dostępność potwierdza dopiero observedAt.',
}
const nasdaq = {
    source: 'nasdaq-rtat10',
    url: nasdaqUrl,
    dataUrl: nasdaqDataUrl,
    frequency: 'daily',
    asOfKind: 'end-of-report-date',
    coverage: 'Bezpłatna tabela NDAQ/RTAT10 obejmuje do 10 walorów i wymaga klucza Nasdaq Data Link. Brak symbolu oznacza brak obserwacji.',
    methodology: 'Activity to udział waloru w wartości obrotu detalicznego (0–1). Sentiment to wynik przepływu netto z ostatnich 10 sesji (−100 do +100).',
    timing: 'Dane sesyjne z opóźnieniem 1 dnia. Specyfikacja Nasdaq wskazuje dostawę następnego dnia do 06:00 ET. AsOf oznacza koniec daty transakcji w ET, a dostępność potwierdza dopiero observedAt.',
    timingUrl: 'https://static.quandl.com/RTAT/RTAT_overview.pdf',
}

const iso = ms => new Date(ms).toISOString()
const symbolPattern = /^[A-Z0-9][A-Z0-9./-]{0,14}$/
const months = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ')
const pad = value => String(value).padStart(2, '0')
const localHours = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function reportDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '')) throw new Error('Nieprawidłowa data raportu.')
    const noon = Date.parse(value + 'T12:00:00Z')
    if (!Number.isFinite(noon) || iso(noon).slice(0, 10) !== value || !isWeekday(value)) {
        throw new Error('Data raportu nie odpowiada dniowi sesyjnemu.')
    }
    return value
}

function easternTime(date, hour, minute) {
    // Report times are daytime in New York. A UTC-noon anchor avoids DST ambiguity.
    const noon = Date.parse(date + 'T12:00:00Z')
    const [hourAtNoon, minuteAtNoon] = localHours.format(noon).split(':').map(Number)
    return noon + (hour * 60 + minute - hourAtNoon * 60 - minuteAtNoon) * 60_000
}

function fidelityTime(value) {
    const m = /^As of ([A-Za-z]{3})-(\d{1,2})-(\d{4}) (\d{1,2}):([0-5]\d)(?::([0-5]\d))? ([AP]M) E(?:[DS])?T$/i.exec(value?.trim?.() ?? '')
    const month = m ? months.findIndex(entry => entry.toLowerCase() === m[1].toLowerCase()) + 1 : 0
    if (!month || +m[4] < 1 || +m[4] > 12) throw new Error('Fidelity nie podało czytelnego znacznika czasu ET.')
    const [, , day, year, hour, minute, seconds, period] = m
    const sessionDate = reportDate(year + '-' + pad(month) + '-' + pad(day))
    const hour24 = +hour % 12 + (period.toUpperCase() === 'PM' ? 12 : 0)
    return { sessionDate, asOf: iso(easternTime(sessionDate, hour24, +minute) + +(seconds ?? 0) * 1000) }
}

function orderCount(value) {
    if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(String(value ?? ''))) return null
    const count = Number(String(value).replaceAll(',', ''))
    return Number.isSafeInteger(count) ? count : null
}

function parseFidelity(payload) {
    const timing = fidelityTime(payload?.timestamp)
    if (!Array.isArray(payload.orders) || !payload.orders.length || payload.orders.length > 6) {
        throw new Error('Brak publicznego rankingu Fidelity do 6 walorów.')
    }
    const rows = payload.orders.map((row, index) => {
        const { symbol, buysPct: buyPct, sellsPct: sellPct } = row ?? {}
        const buyOrders = orderCount(row?.buyOrderTotal)
        const sellOrders = orderCount(row?.sellOrderTotal)
        const total = buyOrders + sellOrders
        if (!symbolPattern.test(symbol ?? '') ||
            ![buyPct, sellPct].every(v => Number.isFinite(v) && v >= 0 && v <= 100) ||
            Math.abs(buyPct + sellPct - 100) > 0.021 ||
            buyOrders === null || sellOrders === null || total < 1 ||
            Math.abs(buyPct - 100 * buyOrders / total) > 0.021) {
            throw new Error('Fidelity zwróciło nieprawidłowy wiersz rankingu.')
        }
        return { symbol, rank: index + 1, buyPct, sellPct, buyOrders, sellOrders }
    })
    if (new Set(rows.map(row => row.symbol)).size !== rows.length) throw new Error('Fidelity powtórzyło symbol w rankingu.')
    return { ...timing, rows }
}

async function request(fetcher, url, options = {}) {
    const response = await fetcher(url, {
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(7000),
        ...options,
    })
    if (!response.ok) throw new Error('HTTP ' + response.status)
    return response
}

async function readFidelity(fetcher) {
    const headers = { accept: 'application/json', referer: fidelityUrl }
    // Standard anonymous-client initialization used by the public research page.
    const session = await request(fetcher, fidelityBase + '/api/tokens', { headers })
    const { csrfToken } = await session.json()
    const cookies = session.headers.getSetCookie().map(header => header.split(';', 1)[0]).join('; ')
    if (typeof csrfToken !== 'string' || !csrfToken || !cookies) throw new Error('Fidelity nie uruchomiło publicznej sesji.')
    const response = await request(fetcher, fidelity.dataUrl, {
        method: 'POST',
        headers: {
            ...headers,
            origin: new URL(fidelityUrl).origin,
            'content-type': 'application/json',
            'x-csrf-token': csrfToken,
            cookie: cookies,
        },
        body: JSON.stringify({ pageNum: 6 }),
    })
    return parseFidelity(await response.json())
}

function quotedField(html, label) {
    const pattern = '<span\\b[^>]*>\\s*' + label + '\\s*</span>\\s*<span\\b[^>]*>\\s*([^<]+?)\\s*</span>'
    return new RegExp(pattern, 'i').exec(html)?.[1] ?? ''
}

function parseDefiance(html) {
    const section = /<div\b[^>]*class="fund-details-asof"[^>]*>\s*Data as of\s*<strong>(\d{2})\/(\d{2})\/(\d{4})<\/strong>[\s\S]*?<span\b[^>]*class="qqqy-disclosures"/i.exec(html)
    if (!section) throw new Error('Brak datowanej sekcji Fund Details MUZ.')
    const [details, month, day, year] = section
    const fundSymbol = quotedField(details, 'Ticker')
    const cusip = quotedField(details, 'CUSIP')
    const sharesOutstanding = orderCount(quotedField(details, 'Shares Outstanding'))
    const navLabel = quotedField(details, 'NAV')
    const nav = /^\$\d+(?:,\d{3})*(?:\.\d+)?$/.test(navLabel) ? Number(navLabel.slice(1).replaceAll(',', '')) : NaN
    if (fundSymbol !== 'MUZ' || !/^[0-9A-Z]{9}$/.test(cusip) || !(sharesOutstanding > 0) ||
        !Number.isFinite(nav) || nav <= 0) {
        throw new Error('Brak zgodnego NAV, liczby jednostek lub identyfikatora MUZ.')
    }
    const sessionDate = reportDate(year + '-' + month + '-' + day)
    return {
        sessionDate,
        asOf: iso(regularClose(sessionDate)),
        rows: [{ symbol: 'MU', fundSymbol, sharesOutstanding, nav, currency: 'USD', leverage: -2, shareBasis: 'CUSIP:' + cusip }],
    }
}

async function readDefiance(fetcher) {
    const response = await request(fetcher, defiance.url, { headers: { accept: 'text/html' } })
    return parseDefiance(await response.text())
}

function parseNasdaq(payload) {
    const { columns, data } = payload?.datatable ?? {}
    if (!Array.isArray(columns) || !Array.isArray(data) || !data.length) throw new Error('Brak publicznych wierszy RTAT10.')
    const indexes = ['date', 'ticker', 'activity', 'sentiment'].map(name => columns.findIndex(c => c?.name === name))
    if (indexes.includes(-1)) throw new Error('Zmieniona struktura tabeli RTAT10.')
    const [dateIndex, tickerIndex, activityIndex, sentimentIndex] = indexes
    const sessionDate = reportDate(data.reduce((max, row) => row?.[dateIndex] > max ? row[dateIndex] : max, ''))
    const rows = data.filter(row => row?.[dateIndex] === sessionDate).map(row => {
        const symbol = row[tickerIndex]
        const retailActivity = row[activityIndex]
        const retailSentiment = row[sentimentIndex]
        if (!symbolPattern.test(symbol ?? '') || !Number.isFinite(retailActivity) || retailActivity < 0 ||
            retailActivity > 1 || !Number.isFinite(retailSentiment) || Math.abs(retailSentiment) > 100) {
            throw new Error('RTAT10 zwrócił nieprawidłowy wiersz.')
        }
        return { symbol, retailActivity, retailSentiment }
    })
    if (rows.length > 10 || new Set(rows.map(row => row.symbol)).size !== rows.length) {
        throw new Error('Dane nie odpowiadają rankingowi RTAT10.')
    }
    return { sessionDate, asOf: iso(easternTime(sessionDate, 23, 59) + 59_999), rows }
}

async function readNasdaq(fetcher, apiKey, clock) {
    if (typeof apiKey !== 'string' || !apiKey.trim()) {
        throw new Error('Bezpłatny RTAT10 wymaga opcjonalnego klucza Nasdaq Data Link (NASDAQ_DATA_LINK_API_KEY).')
    }
    const url = new URL(nasdaq.dataUrl)
    url.searchParams.set('date.gte', iso(clock() - 14 * dayMs).slice(0, 10))
    url.searchParams.set('qopts.per_page', '150')
    url.searchParams.set('api_key', apiKey.trim())
    let response
    try {
        response = await fetcher(url.href, {
            cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(7000), headers: { accept: 'application/json' },
        })
    } catch {
        throw new Error('Nie udało się pobrać RTAT10 z Nasdaq Data Link.')
    }
    if (!response.ok) throw new Error('Nasdaq Data Link zwrócił HTTP ' + response.status + ' dla RTAT10.')
    let payload
    try { payload = await response.json() } catch { throw new Error('RTAT10 zwrócił nieprawidłowy format odpowiedzi.') }
    return parseNasdaq(payload)
}

async function observe(source, loader, { clock, fetcher, staleAfterDays }) {
    try {
        const result = await loader(fetcher)
        const observedAt = iso(clock())
        const age = Date.parse(observedAt) - Date.parse(result.asOf)
        if (age < 0) {
            return { ...source, observedAt, status: 'unavailable', asOf: null, rows: [], error: 'Data raportu jest późniejsza od chwili odczytu.' }
        }
        // Coarse age limit for diagnostics. Strategies use the actual trading-session calendar separately.
        return {
            ...source, ...result, observedAt, status: 'ok',
            freshness: age > staleAfterDays * dayMs ? 'stale' : 'current',
            rows: result.rows.map(row => ({ ...row, sessionDate: result.sessionDate })),
        }
    } catch (error) {
        return { ...source, observedAt: iso(clock()), status: 'unavailable', asOf: null, rows: [], error: error.message }
    }
}

// Each source is isolated. Omit now in production to stamp the completed read.
// A fixed Date/epoch or a clock function can be supplied for deterministic tests.
// Nasdaq is queried only when its optional Data Link key is configured.
export async function fetchRetailSources({
    now, fetcher = fetch, nasdaqApiKey = process.env.NASDAQ_DATA_LINK_API_KEY,
} = {}) {
    const clock = now === undefined ? Date.now : typeof now === 'function' ? now : () => +now
    return Promise.all([
        observe(fidelity, readFidelity, { clock, fetcher, staleAfterDays: 5 }),
        observe(nasdaq, load => readNasdaq(load, nasdaqApiKey, clock), { clock, fetcher, staleAfterDays: 6 }),
        observe(defiance, readDefiance, { clock, fetcher, staleAfterDays: 5 }),
    ])
}

