import { isWeekday, nextDay, nyDate, regularClose, regularOpen } from './sesje.mjs'

const minuteMs = 60_000
const dayMs = 24 * 60 * minuteMs
const occHost = 'https://marketdata.theocc.com'
const occOptions = {
    source: 'occ_options_mu_0_7d',
    url: 'https://www.theocc.com/market-data/market-data-reports/other-market-data-info/batch-processing/volume-query-batch-processing',
    dataUrl: occHost + '/volume-query',
    frequency: 'daily',
    asOfKind: 'session-close',
    coverage: 'MU, opcje akcyjne OSTK, wszystkie raportowane klasy kont, giełdy i symbole opcji na tę akcję. Osiem dat kalendarzowych: od dnia sesji do siedmiu dni po nim.',
    methodology: 'Dzienny wolumen call i put według terminu wygaśnięcia. Raport liczy dwie strony każdego kontraktu. Sumy C/F/M dzielimy przez dwa po sprawdzeniu spójności. Brak danych o otwartych pozycjach, agresorze, kierunku netto, dźwigni lub otwarciu transakcji.',
    timing: 'Raport dzienny po sesji. AsOf oznacza regularne zamknięcie sesji akcji w ET jako punkt odniesienia. Godziny publikacji OCC nie podaje. Dostępność potwierdza observedAt.',
}

const cftc = {
    source: 'cftc_tff_nq',
    url: 'https://publicreporting.cftc.gov/Commitments-of-Traders/TFF-Futures-Only/gpe5-46if',
    dataUrl: 'https://publicreporting.cftc.gov/resource/gpe5-46if.json',
    frequency: 'weekly',
    asOfKind: 'position-date',
    coverage: 'Kontrakty futures E-mini Nasdaq-100 na CME, kod CFTC 209742. NQ oznacza kontekst indeksu Nasdaq-100, bez opcji, Micro E-mini, ETF-u, danych spółek lub pozycji poszczególnych inwestorów.',
    methodology: 'Pozycje długie, krótkie i spread w kontraktach według grup raportujących (dealerzy, zarządzający aktywami, fundusze lewarowane) oraz łączny open interest rynku. Klasyfikacja funduszy nie podaje wielkości ich dźwigni.',
    timingUrl: 'https://www.cftc.gov/MarketReports/CommitmentsofTraders/ReleaseSchedule/index.htm',
    timing: 'PositionDate to dzień pozycji, zwykle wtorek. AsOf technicznie oznacza koniec tej daty w ET. Raport wychodzi zwykle w piątek o 15:30 ET. Nagłówek datasetModifiedAt dotyczy całego zbioru. Dostępność danego rekordu potwierdza observedAt.',
}

const iso = value => new Date(value).toISOString()
const shiftDay = (day, offset) => iso(Date.parse(day + 'T12:00:00Z') + offset * dayMs).slice(0, 10)
const compactDay = day => day.replaceAll('-', '')
const isDate = day => /^\d{4}-\d{2}-\d{2}$/.test(day ?? '') &&
    Number.isFinite(Date.parse(day)) && iso(Date.parse(day)).slice(0, 10) === day

function occDate(value) {
    const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value)
    const day = match && [match[3], match[1], match[2]].join('-')
    if (!isDate(day)) throw new Error('OCC zwróciło nieprawidłową datę.')
    return day
}

function integer(value) {
    const number = typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value)
        ? Number(value) : NaN
    if (!Number.isSafeInteger(number) || number < 0) throw new Error('Brak prawidłowej liczby kontraktów.')
    return number
}

async function download(fetcher, url, signal, limit) {
    const response = await fetcher(url, { signal, cache: 'no-store', redirect: 'error' })
    const reader = response.body?.getReader()
    try {
        if (!response.ok) throw new Error('HTTP ' + response.status)
        if (!reader) throw new Error('Brak treści raportu.')
        if (Number(response.headers.get('content-length')) > limit) throw new Error('Przekroczono limit wielkości raportu.')
        const decoder = new TextDecoder()
        let size = 0
        let body = ''
        for (;;) {
            const { value, done } = await reader.read()
            if (done) return { body: body + decoder.decode(), headers: response.headers }
            size += value.byteLength
            if (size > limit) throw new Error('Przekroczono limit wielkości raportu.')
            body += decoder.decode(value, { stream: true })
        }
    } finally {
        if (reader) {
            await reader.cancel().catch(() => {})
            reader.releaseLock()
        }
    }
}

async function latestOccDay(fetcher, reference, signal) {
    const today = nyDate.format(reference)
    const latest = reference < regularClose(today) ? shiftDay(today, -1) : today
    const earliest = shiftDay(latest, -7)
    const previousMonth = shiftDay(latest.slice(0, 7) + '-01', -1)
    const months = previousMonth >= earliest ? [latest, previousMonth] : [latest]
    for (const month of months) {
        const url = occHost + '/daily-volume-statistics?reportDate=' + compactDay(month) + '&format=csv'
        const { body } = await download(fetcher, url, signal, 16_384)
        if (body.trim() === 'Report is not available.') continue
        const [title, header, ...lines] = body.trim().split(/\r?\n/)
        if (!title.startsWith('Daily OCC Contract Volume - ') || header !== 'Date,Equity,Index/Others,Debt,Futures,OCC Total') {
            throw new Error('Nierozpoznany format kalendarza raportów OCC.')
        }
        const dates = []
        for (const line of lines) {
            const match = /^(\d{2}\/\d{2}\/\d{4}),"([\d,]+)",/.exec(line)
            if (!match) break
            const day = occDate(match[1])
            if (day.slice(0, 7) === month.slice(0, 7) && day >= earliest && day <= latest &&
                isWeekday(day) && integer(match[2].replaceAll(',', '')) > 0) dates.push(day)
        }
        if (dates.length) return dates.sort().at(-1)
    }
    throw new Error('OCC nie podało potwierdzonej daty ostatniej sesji.')
}

async function readOccExpiry(fetcher, sessionDate, expiry, signal) {
    const query = new URLSearchParams({
        reportDate: compactDay(sessionDate), format: 'csv', volumeQueryType: 'O',
        symbolType: 'U', symbol: 'MU', reportType: 'D', accountType: 'ALL',
        productKind: 'OSTK', porc: 'BOTH', contractDt: compactDay(expiry),
    })
    const { body } = await download(fetcher, occOptions.dataUrl + '?' + query, signal, 65_536)
    if (body.trim() === 'No record(s) found') return null
    const [header, ...lines] = body.trim().split(/\r?\n/)
    if (header !== 'quantity,underlying,symbol,actype,porc,exchange,actdate,contractDate' || !lines.length) {
        throw new Error('Brak wierszy opcji MU z potwierdzoną datą sesji i wygaśnięcia.')
    }
    const groups = new Map()
    const exchanges = new Set()
    for (const line of lines) {
        const [quantity, underlying, root, account, kind, exchange, day, expiration, extra] = line.split(',')
        if (extra !== undefined || underlying !== 'MU' || !/^[A-Z0-9.-]{1,6}$/.test(root ?? '') ||
            !/^[CFM]$/.test(account ?? '') || !/^[CP]$/.test(kind ?? '') ||
            !/^[A-Z0-9]{1,8}$/.test(exchange ?? '') || occDate(day) !== sessionDate || occDate(expiration) !== expiry) {
            throw new Error('Niespójny wiersz opcji OCC.')
        }
        const key = [kind, exchange, root].join('|')
        const group = groups.get(key) ?? new Map()
        if (group.has(account)) throw new Error('Powtórzony wiersz opcji OCC.')
        group.set(account, integer(quantity))
        groups.set(key, group)
        exchanges.add(exchange)
    }
    const totals = { C: 0, P: 0 }
    for (const [key, group] of groups) {
        const sides = integer([...group.values()].reduce((sum, count) => sum + count, 0))
        if (sides % 2) throw new Error('Nieparzysta liczba stron kontraktów OCC w grupie.')
        totals[key[0]] = integer(totals[key[0]] + sides / 2)
    }
    return { ...totals, exchanges: [...exchanges] }
}

async function readOcc(fetcher, reference) {
    const signal = AbortSignal.timeout(12_000)
    const sessionDate = await latestOccDay(fetcher, reference, signal)
    const dates = Array.from({ length: 8 }, (_, dte) => shiftDay(sessionDate, dte))
    const expirations = []
    const noRecordDates = []
    const exchanges = new Set()
    let callVolume = 0
    let putVolume = 0
    for (let start = 0; start < dates.length; start += 4) {
        const batch = dates.slice(start, start + 4)
        const results = await Promise.all(batch.map(date => readOccExpiry(fetcher, sessionDate, date, signal)))
        for (const [index, report] of results.entries()) {
            if (report === null) {
                noRecordDates.push(batch[index])
                continue
            }
            expirations.push(batch[index])
            callVolume = integer(callVolume + report.C)
            putVolume = integer(putVolume + report.P)
            for (const exchange of report.exchanges) exchanges.add(exchange)
        }
    }
    if (!expirations.length) throw new Error('OCC nie zwróciło żadnej obserwacji dla opcji MU w oknie 0–7 dni.')
    const row = {
        symbol: 'MU', scope: 'equity_options', minDte: 0, maxDte: 7, expirations, noRecordDates,
        reportedExchanges: [...exchanges].sort(), volumeUnit: 'contracts',
        callVolume, putVolume, grossVolume: integer(callVolume + putVolume), openInterest: null,
    }
    return { asOf: iso(regularClose(sessionDate)), sessionDate, rows: [row] }
}

const cftcPositions = [
    ['dealer', 'dealer_positions_long_all', 'dealer_positions_short_all', 'dealer_positions_spread_all'],
    ['assetManagers', 'asset_mgr_positions_long', 'asset_mgr_positions_short', 'asset_mgr_positions_spread'],
    ['leveragedFunds', 'lev_money_positions_long', 'lev_money_positions_short', 'lev_money_positions_spread'],
]

async function readCftc(fetcher, reference) {
    const fields = ['cftc_contract_market_code', 'report_date_as_yyyy_mm_dd', 'open_interest_all',
        ...cftcPositions.flatMap(([, ...columns]) => columns)]
    const query = new URLSearchParams({
        cftc_contract_market_code: '209742', $order: 'report_date_as_yyyy_mm_dd DESC',
        $limit: '1', $select: fields.join(','),
    })
    const { body, headers } = await download(fetcher, cftc.dataUrl + '?' + query, AbortSignal.timeout(7_000), 16_384)
    const data = JSON.parse(body)
    if (!Array.isArray(data) || data.length !== 1 || data[0]?.cftc_contract_market_code !== '209742') {
        throw new Error('Brak potwierdzonego wiersza CFTC dla NQ.')
    }
    const [record] = data
    const dateMatch = /^(\d{4}-\d{2}-\d{2})(?:T00:00:00(?:\.0{1,3})?)?$/.exec(record.report_date_as_yyyy_mm_dd ?? '')
    const positionDate = dateMatch?.[1]
    if (!isDate(positionDate) || !isWeekday(positionDate)) throw new Error('Brak prawidłowej daty pozycji CFTC.')
    const endOfDay = regularOpen(nextDay(positionDate)) - (9 * 60 + 30) * minuteMs - 1
    if (endOfDay > reference) throw new Error('Data pozycji CFTC wykracza poza chwilę odniesienia.')
    const modified = Date.parse(headers.get('last-modified'))
    const datasetModifiedAt = Number.isFinite(modified) ? iso(modified) : null
    const row = {
        symbol: 'NQ', scope: 'index_futures', contractName: 'CME E-mini Nasdaq-100',
        contractCode: '209742', openInterest: integer(record.open_interest_all),
    }
    for (const [group, long, short, spread] of cftcPositions) {
        row[group] = { long: integer(record[long]), short: integer(record[short]), spreading: integer(record[spread]) }
    }
    return { asOf: iso(endOfDay), sessionDate: positionDate, positionDate, datasetModifiedAt, rows: [row] }
}

export async function fetchPositioningSources({ now, fetcher = globalThis.fetch } = {}) {
    const reference = now === undefined ? new Date() : new Date(now)
    if (!Number.isFinite(+reference)) throw new TypeError('Nieprawidłowa chwila odniesienia.')
    // An injected time and fetcher provide deterministic fixtures. Live reads use the actual completion time.
    const observeTime = () => now !== undefined && fetcher !== globalThis.fetch ? +reference : Date.now()
    async function read(source, loader) {
        try {
            const result = await loader(fetcher, reference)
            const observed = observeTime()
            const age = observed - Date.parse(result.asOf)
            if (age < 0) throw new Error('Chwila raportu wykracza poza czas odczytu.')
            if (Date.parse(result.datasetModifiedAt) > observed) result.datasetModifiedAt = null
            return { ...source, ...result, observedAt: iso(observed), publishedAt: null,
                delayMinutes: Math.floor(age / minuteMs), status: 'ok' }
        } catch (error) {
            return {
                ...source, observedAt: iso(observeTime()), asOf: null, publishedAt: null,
                status: 'unavailable', sessionDate: null, rows: [],
                error: error instanceof SyntaxError ? 'Nierozpoznany format raportu.' : String(error?.message ?? error).slice(0, 160),
            }
        }
    }
    return Promise.all([read(occOptions, readOcc), read(cftc, readCftc)])
}

