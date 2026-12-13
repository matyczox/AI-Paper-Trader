import {koreaDisplay} from './korea.mjs'
import {snapshots, latest} from './opcje-usa.mjs'
import {research, dailyBoard} from './usa.mjs'
import {usCalendar} from './sesje.mjs'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync, renameSync, rmSync, openSync, closeSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { validatePriceBasis } from './splity.mjs'
import { auditTrail, recordTrialRun } from './audyt-prob.mjs'
import { nyDate, regularOpen, sessionCutoff, seoulDate, seoulOpen, seoulClose, seoulCutoff, seoulZone } from './sesje.mjs'
import { companies, instruments, kospiSymbol } from './obserwacja.mjs'
import { filename as planFile, planWindows, readPlans, settlePlans, planView, planUniverse } from './plan-ai.mjs'
import { relativeSnapshot } from './badanie.mjs'
import { mainFolderOf } from './arena.mjs'
import { publishSessionQuotes } from './panel-kursy.mjs'
import { arenaPanelView } from './intraday-detal-ocena.mjs'
import { openRetailJournal } from './intraday-detal.mjs'
import { openRetailTrial } from './intraday-detal-proba.mjs'
import { trialFee, trialView, trialVersionView, trialSymbols, newTrialBook, observeTrials, simulateTrials, registerAssessment, addForecast, resolveForecast, spansEarnings } from './proby.mjs'
import { startRun, endRun, logEvent, logSource, sourceOf, errorText, trialEvents, safely } from './zdarzenia.mjs'

const cashAtStart = 10_000
const cost = trialFee
const researchSymbols = research
const stocks = trialSymbols
const observedStocks = [...new Set([...stocks, ...Object.keys(companies)])]
const tickers = ['SPY', 'QQQ', 'SMH', kospiSymbol, ...observedStocks]
const cboePage = 'https://www.cboe.com/tradable_products/vix/vix-historical-data/'
const cnnPage = 'https://www.cnn.com/markets/fear-and-greed'
const secondarySentiment = 'https://fgscore.com/en/markets/sp500'
const request = promisify(execFile)
const path = name => fileURLToPath(new URL(name, import.meta.url))

function save(name, content) {
    const temporary = name + '.' + randomUUID() + '.tmp'
    writeFileSync(path(temporary), content, 'utf8')
    try {
        renameSync(path(temporary), path(name))
    } finally {
        rmSync(path(temporary), { force: true })
    }
}

function json(file) {
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
}

// Dziennik zdarzeń: host, ścieżka bez parametrów zapytania, czas i wynik; quiet = loguje wywołujący (marketData).
async function download(url, { timeout = 16, agent = 'Mozilla/5.0', maxBuffer = 4_000_000, quiet = false } = {}) {
    const started = Date.now()
    let stdout
    try {
        ({ stdout } = await request('curl.exe', [
            '-fsSL', '--compressed', '--max-time', String(timeout), '-A', agent, url,
        ], { windowsHide: true, maxBuffer }))
    } catch (error) {
        if (!quiet) logSource({ ...sourceOf(url), ok: false, ms: Date.now() - started, error: errorText(error) })
        throw error
    }
    if (!quiet) logSource({ ...sourceOf(url), ok: true, ms: Date.now() - started })
    return stdout
}

// Yahoo używa sufiksu waluty dla par, np. BTC-USD. Typ instrumentu sprawdzamy też w odpowiedzi.
export function checkSymbol(symbol) {
    if (/-(?:[A-Z]{3}|USDT|USDC)$|=/.test(symbol)) throw new Error('Dostępne są wyłącznie akcje, ETF-y i indeksy.')
}

async function equity(symbol, usCutoff, now, { from, priorSeries } = {}) {
    checkSymbol(symbol)
    const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(symbol) +
        (from ? '?period1=' + Date.parse(from + 'T00:00:00Z') / 1000 + '&period2=' + Math.ceil(+now / 1000) : '?range=2y') +
        '&interval=1d&events=div%2Csplits'
    const read=async address=>JSON.parse(await download(address,{quiet:true})).chart.result?.[0]
    let result
    try {
        result=await read(url)
        if(!result?.timestamp?.length) throw Error('Brak sesji w odpowiedzi Yahoo.')
    } catch(error) {
        if(instruments[symbol]?.currency!=='KRW') throw error
        result=await read(url.replace('query1.finance.yahoo.com','query2.finance.yahoo.com'))
    }
    const currency = instruments[symbol]?.currency ?? 'USD'
    const korean = currency === 'KRW'
    if (result?.meta.symbol !== symbol || !['EQUITY', 'ETF', 'INDEX'].includes(result.meta.instrumentType) || result.meta.currency !== currency ||
        (korean && result.meta.exchangeTimezoneName !== seoulZone)) {
        throw new Error('Nieobsługiwany typ instrumentu, symbol lub waluta')
    }
    const dateFormat = korean ? seoulDate : nyDate
    const openTime = korean ? seoulOpen : regularOpen
    const cutoff = korean ? seoulCutoff(now) : usCutoff
    const today = dateFormat.format(now)
    const prices = result.indicators.quote[0]
    const reported = result.timestamp.map((timestamp, i) => ({
        date: dateFormat.format(new Date(timestamp * 1000)),
        open: prices.open[i], high: prices.high[i],
        low: prices.low[i], close: prices.close[i], volume: prices.volume[i],
    }))
    const lastQuoteAt = new Date(result.meta.regularMarketTime * 1000)
    const latest = reported.at(-1)
    if (symbol === kospiSymbol && latest && latest.date <= cutoff && latest.close === null &&
        result.meta.instrumentType === 'INDEX' && Number.isFinite(+lastQuoteAt)) {
        // Yahoo sometimes provides the final index value in metadata before filling the daily close.
        const close = result.meta.regularMarketPrice
        const reportedEnd = new Date((result.meta.currentTradingPeriod?.regular?.end ?? 0) * 1000)
        const end = Math.max(seoulClose(latest.date),
            Number.isFinite(+reportedEnd) && seoulDate.format(reportedEnd) === latest.date ? +reportedEnd : 0)
        if (dateFormat.format(lastQuoteAt) === latest.date && +lastQuoteAt >= end && +lastQuoteAt <= +now &&
            Number.isFinite(close) && close > 0 && close >= latest.low && close <= latest.high) {
            latest.close = close
            latest.closeSource = 'yahoo_regular_market_price'
        }
    }
    const calendar = reported.filter(bar => Number.isFinite(bar.open) && bar.open > 0 &&
        openTime(bar.date) <= +now).map(bar => bar.date)
    const bars = reported.filter(bar => bar.date <= cutoff && [bar.open, bar.high, bar.low, bar.close]
        .every(value => Number.isFinite(value) && value > 0))
    if (bars.length < 50) throw new Error('Za mało wiarygodnych sesji')
    const splits = Object.values(result.events?.splits ?? {}).map(event => ({
        date: dateFormat.format(new Date(event.date * 1000)),
        factor: event.numerator / event.denominator,
    })).filter(event => event.date <= today && Number.isFinite(event.factor) && event.factor > 0).sort((a,b) => a.date.localeCompare(b.date))
    const dividends = Object.values(result.events?.dividends ?? {}).map(event => ({
        date: dateFormat.format(new Date(event.date * 1000)), amount: event.amount,
    })).filter(event => event.date <= today && Number.isFinite(event.amount) && event.amount > 0)
        .sort((a, b) => a.date.localeCompare(b.date))
    const priceAudit = validatePriceBasis(symbol, bars, splits, priorSeries, today)
    const intraday = Number.isFinite(+lastQuoteAt) && dateFormat.format(lastQuoteAt) > cutoff &&
        +lastQuoteAt <= +now && Number.isFinite(result.meta.regularMarketPrice) ?
        { at: lastQuoteAt.toISOString(), price: result.meta.regularMarketPrice } : null
    return { bars, calendar, splits, dividends, priceAudit, intraday, currency,
        source: 'https://finance.yahoo.com/quote/' + encodeURIComponent(symbol) + '/history/' }
}

async function volatility(symbol, cutoff) {
    const url = 'https://cdn.cboe.com/api/global/us_indices/daily_prices/' + symbol + '_History.csv'
    const series = (await download(url)).split(/\r?\n/).slice(1).flatMap(line => {
        const [usaDate, , , , close] = line.split(',')
        if (!usaDate || !/^\d{2}\/\d{2}\/\d{4}$/.test(usaDate) || !(Number(close) > 0)) return []
        const [month, day, year] = usaDate.split('/')
        const date = [year, month, day].join('-')
        return date <= cutoff ? [[date, Number(close)]] : []
    })
    if (!series.length) throw new Error('Brak zamknięć Cboe')
    return { series: series.slice(-260), source: cboePage }
}

function sentimentHistory(points, now) {
    const dated = new Map()
    for (const { t, v } of points) {
        if (!Number.isFinite(t) || t > +now || !Number.isFinite(v) || v < 0 || v > 100) continue
        dated.set(new Date(t).toISOString().slice(0, 10), v)
    }
    return [...dated.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(-120)
}

async function sentiment(now) {
    try {
        const payload = JSON.parse(await download('https://production.dataviz.cnn.io/index/fearandgreed/graphdata'))
        const cnn = payload.fear_and_greed
        const at = new Date(cnn.timestamp)
        if (!Number.isFinite(+at) || +at > +now || !(cnn.score >= 0 && cnn.score <= 100)) {
            throw new Error('Nieprawidłowy odczyt CNN')
        }
        return { value: Number(cnn.score), date: nyDate.format(at), detail: at.toISOString(),
            label: cnn.rating, source: cnnPage, secondary: false,
            series: sentimentHistory((payload.fear_and_greed_historical?.data ?? []).map(point =>
                ({ t: point.x, v: point.y })), now) }
    } catch {
        const page = await download(secondarySentiment)
        const gauge = page.match(/aria-label="Sentiment score: (\d+), ([^"]+)"/)
        const published = page.match(/Market timestamp.{0,250}?([A-Z][a-z]{2} \d{1,2}, \d{4}, \d{1,2}:\d{2} [AP]M E[DS]T)/s)
        if (!gauge || Number(gauge[1]) > 100 || !published) {
            throw new Error('Brak odczytu z datą w źródle zastępczym')
        }
        const marketTime = new Date(published[1])
        if (!Number.isFinite(+marketTime) || +marketTime > +now) throw new Error('Nieprawidłowa data indeksu')
        const chart = page.replaceAll('\\"', '"').match(/"points":(\[\{"t":[\s\S]*?\}\])/)
        const series = chart ? sentimentHistory(JSON.parse(chart[1]), now) : []
        return { value: Number(gauge[1]), date: nyDate.format(marketTime), detail: published[1],
            label: gauge[2], source: secondarySentiment, secondary: true, series }
    }
}

function average(values) {
    return values.reduce((sum, value) => sum + value, 0) / values.length
}

function rsi(bars, period = 14) {
    let gain = 0
    let loss = 0
    for (let i = 1; i < bars.length; i++) {
        const change = bars[i].close - bars[i - 1].close
        const up = Math.max(change, 0)
        const down = Math.max(-change, 0)
        gain = i <= period ? gain + up / period : (gain * (period - 1) + up) / period
        loss = i <= period ? loss + down / period : (loss * (period - 1) + down) / period
    }
    if (!loss) return gain ? 100 : 50
    return 100 - 100 / (1 + gain / loss)
}

function indicators(bars) {
    const last = bars.at(-1)
    const changes = bars.slice(-21).slice(1).map((bar, i) => Math.log(bar.close / bars.at(i - 21).close))
    const mean = average(changes)
    const volatility20 = Math.sqrt(252 * changes.reduce((sum, value) => sum + (value - mean) ** 2, 0) / 19)
    const volume20 = average(bars.slice(-21, -1).map(bar => bar.volume))
    const sma = sessions => bars.length >= sessions ? average(bars.slice(-sessions).map(bar => bar.close)) : null
    return {
        date: last.date, close: last.close, high: last.high, low: last.low,
        ...(last.closeSource ? { closeSource: last.closeSource } : {}),
        previousHigh: bars.at(-2).high, previousLow: bars.at(-2).low, day: last.close / bars.at(-2).close - 1,
        month: last.close / bars.at(-21).close - 1,
        rsi: rsi(bars), sma50: sma(50), sma200: sma(200),
        volumeRatio: volume20 > 0 ? last.volume / volume20 : null,
        volatility20,
    }
}

async function marketData(symbols, now, includeRisk = false, { from, windows = {}, cutoff = sessionCutoff(now) } = {}) {
    const prior = !from && existsSync(path('rynek.json')) ? json(path('rynek.json')).market : null
    const sources = [...new Set(symbols)].map(symbol => [symbol, () => equity(symbol, cutoff, now,
        { from: from ?? windows[symbol], priorSeries: prior?.[symbol]?.series }), true])
    if (includeRisk) sources.push(
        ...['VIX', 'VXN'].map(symbol => [symbol, () => volatility(symbol, cutoff)]),
        ['Fear & Greed', () => sentiment(now)],
    )
    const data = {}
    const errors = {}
    // Limit simultaneous requests to a provider.
    for (let start = 0; start < sources.length; start += 5) {
        await Promise.all(sources.slice(start, start + 5).map(async ([name, load, track]) => {
            const began = Date.now()
            try {
                data[name] = await load()
                if (track) logSource({ name: 'yahoo_chart', symbol: name, ok: true, ms: Date.now() - began, bars: data[name].bars?.length ?? null })
            } catch (error) {
                if (track) logSource({ name: 'yahoo_chart', symbol: name, ok: false, ms: Date.now() - began, error: errorText(error) })
                const http = error.stderr?.match(/returned error: (\d{3})/)?.[1]
                errors[name] = http ? 'Źródło zwróciło HTTP ' + http :
                    error.code === undefined ? error.message : 'Źródło chwilowo niedostępne'
            }
        }))
    }
    return { cutoff, data, errors, fetchedAt: new Date().toISOString() }
}





function trialBook(now) {
    return existsSync(path('proby.json')) ? json(path('proby.json')) : newTrialBook(now)
}

// Początek okna danych: min(dziś - 2 lata, start księgi - 150 dni). {} = zwykłe range=2y.
function trialWindows(now) {
    const startedAt = existsSync(path('proby.json')) ? Date.parse(json(path('proby.json')).startedAt) : NaN
    const twoYears = new Date(+now)
    twoYears.setUTCFullYear(twoYears.getUTCFullYear() - 2)
    if (!Number.isFinite(startedAt) || startedAt - 150 * 86_400_000 >= +twoYears) return {}
    const from = new Date(startedAt - 150 * 86_400_000).toISOString().slice(0, 10)
    return Object.fromEntries([...stocks, 'SMH', 'SPY'].map(symbol => [symbol, from]))
}

// Archiwum świec: raz na datę cutoff, bez nadpisywania; tylko przy kompletnym zestawie 12 symboli.
function archiveCandles(data, now, fetchedAt = now.toISOString()) {
    const cutoff = sessionCutoff(now)
    const file = 'archiwum-swiec/' + cutoff + '.json'
    const symbols = [...stocks, 'SMH', 'SPY']
    if (existsSync(path(file)) || !symbols.every(symbol => data[symbol]?.bars?.length)) return null
    const bars = {}, dividends = {}, splits = {}
    for (const symbol of symbols) {
        bars[symbol] = data[symbol].bars.slice(-70)
        const start = bars[symbol][0].date
        dividends[symbol] = (data[symbol].dividends ?? []).filter(row => row.date >= start)
        splits[symbol] = (data[symbol].splits ?? []).filter(row => row.date >= start)
    }
    mkdirSync(path('archiwum-swiec'), { recursive: true })
    save(file, JSON.stringify({ cutoff, fetchedAt, bars, dividends, splits }, null, 2) + '\n')
    return file
}

// Migawka rynek.json: archiwum-rynku/<cutoff>_<HHMMSS UTC>.json, bez nadpisywania; pomijana, gdy treść poza polem
// `updated` jest taka sama jak w ostatniej migawce dla tego cutoff. Poza `updated` pomijamy też czasy odczytu
// social.at, który zmienia się przy każdym pobraniu.
function archiveMarket(text, cutoff, updated) {
    const stamp = new Date(updated).toISOString().slice(11, 19).replaceAll(':', '')
    const file = 'archiwum-rynku/' + cutoff + '_' + stamp + '.json'
    const withoutUpdated = value => {
        const copy = JSON.parse(value)
        delete copy.updated
        if (copy.social) delete copy.social.at
        return JSON.stringify(copy)
    }
    const earlier = existsSync(path('archiwum-rynku')) ?
        readdirSync(path('archiwum-rynku')).filter(name => name.startsWith(cutoff + '_') && name.endsWith('.json')).sort() : []
    if (existsSync(path(file))) return null
    if (earlier.length && withoutUpdated(readFileSync(path('archiwum-rynku/' + earlier.at(-1)), 'utf8')) === withoutUpdated(text)) return null
    mkdirSync(path('archiwum-rynku'), { recursive: true })
    save(file, text)
    return { file, sha256: createHash('sha256').update(text, 'utf8').digest('hex') }
}

// Dziennik zdarzeń po odświeżeniu: rynek, migawka i zdarzenia prób (nowe wobec poprzedniego rynek.json.trials).
// Nic tu nie zmienia wyników; każdy krok jest osobno osłonięty, więc błąd zapisu dziennika nie przerywa polecenia.
function logRefresh(result, previousTrials, text) {
    safely('rynek', () => {
        const market = result.market
        const pick = field => Object.fromEntries(tickers.map(symbol => [symbol, market[symbol]?.[field] ?? null]))
        const latest = series => series?.series?.at(-1) ? { date: series.series.at(-1)[0], value: series.series.at(-1)[1] } : null
        const gauge = symbol => market[symbol] ? { rsi: market[symbol].rsi,
            sma50Distance: market[symbol].sma50 ? market[symbol].close / market[symbol].sma50 - 1 : null,
            sma200Distance: market[symbol].sma200 ? market[symbol].close / market[symbol].sma200 - 1 : null } : null
        // Szerokość rynku jak w panelu (widok.html): spółki z SMA 50 i datą zgodną z SPY.
        const breadth = stocks.filter(symbol => market[symbol]?.sma50 && market[symbol].date === market.SPY?.date)
        logEvent('rynek', { cutoff: result.cutoff, closes: pick('close'),
            intraday: Object.fromEntries(tickers.filter(symbol => market[symbol]?.intraday).map(symbol => [symbol, market[symbol].intraday])),
            vix: latest(result.VIX), vxn: latest(result.VXN),
            fear: result.fear ? { value: result.fear.value, date: result.fear.date, label: result.fear.label, secondary: result.fear.secondary } : null,
            breadth: { above50: breadth.filter(symbol => market[symbol].close > market[symbol].sma50).length, count: breadth.length },
            technical: { SMH: gauge('SMH'), SPY: gauge('SPY') }, errors: result.errors })
    })
    safely('migawka rynku', () => {
        const snapshot = archiveMarket(text, result.cutoff, result.updated)
        if (snapshot) logEvent('migawka_rynku', snapshot)
    })
    safely('zdarzenia prób', () => {
        for (const event of trialEvents(previousTrials, result.trials)) logEvent(event.type, event.fields)
    })
}

async function updateTrials(data, now, edit, { earnings, fetchedAt } = {}) {
    const audit = auditTrail()
    const before = audit.at(-1)?.state.book ?? trialBook(now)
    const observed = observeTrials(before, data, now)
    let book = edit ? edit(observed, data, now) : observed
    let trials = simulateTrials(book, data, cashAtStart, cost, now)
    if (trials.unfrozen.length) {
        // Lista wyników pobierana tylko dla spółek, które mają coś do zamrożenia.
        const load = earnings ?? (await import('./wyniki.mjs')).earningsReleases
        const symbols = [...new Set(trials.unfrozen.map(row => row.symbol))]
        const lists = Object.fromEntries(await Promise.all(symbols.map(async symbol =>
            [symbol, await Promise.resolve(load(symbol, now)).catch(() => null)])))
        const frozenAt = now.toISOString()
        book = { ...book, settlements: [...(book.settlements ?? []), ...trials.unfrozen.map(row => ({
            ...row, spansEarnings: spansEarnings(lists[row.symbol], row.date, row.exitDay), frozenAt }))] }
        trials = simulateTrials(book, data, cashAtStart, cost, now)
    }
    if (trials.revisions.added.length) {
        book = { ...book, revisions: [...(book.revisions ?? []), ...trials.revisions.added] }
        trials = simulateTrials(book, data, cashAtStart, cost, now)
    }
    archiveCandles(data, now, fetchedAt)
    const checkpoint = recordTrialRun(audit, book, trials.hasPrices && !trials.waitingFor ? trials : null, now.toISOString())
    if (checkpoint && (before !== book || !existsSync(path('proby.json')) ||
        JSON.stringify(json(path('proby.json'))) !== JSON.stringify(book))) {
        save('proby.json', JSON.stringify(book, null, 2) + '\n')
    }
    return { ...trials, audit: checkpoint ? { at: checkpoint.at, hash: checkpoint.hash,
        version: checkpoint.state.version } : null }
}

async function locked(task) {
    const lock = path('odswiezanie.lock')
    const descriptor = openSync(lock, 'wx')
    try {
        return await task()
    } finally {
        closeSync(descriptor)
        rmSync(lock, { force: true })
    }
}

function archiveResearch(report) {
    const date = new Date(report.at)
    const stamp = date.toISOString().replaceAll(':', '-')
    const file = 'archiwum-analiz/' + stamp + '.json'
    if (!existsSync(path(file))) save(file, JSON.stringify(report, null, 2) + '\n')
}

async function commitAnalysis(report, data) {
    const { recordOptionObservations, snapshotObservations } = await import('./opcje.mjs')
    return locked(async () => {
        recordOptionObservations(snapshotObservations(report.social))
        mkdirSync(path('archiwum-analiz'), { recursive: true })
        const previous = existsSync(path('analiza.json')) ? json(path('analiza.json')) : null
        if (previous) archiveResearch(previous)
        archiveResearch(report)
        safely('analiza', () => logAnalysis(report))
        if (!previous || Date.parse(previous.at) <= Date.parse(report.at)) {
            save('analiza.json', JSON.stringify(report, null, 2) + '\n')
        }
        await updateTrials(data, new Date())
    })
}

// Najnowsza migawka analizy (archiwum-analiz) z daną spółką i czasem wcześniejszym niż ocena.
function analysisSnapshot(symbol, now) {
    const directory = path('archiwum-analiz')
    if (!existsSync(directory)) return null
    let best = null
    for (const name of readdirSync(directory).filter(file => file.endsWith('.json'))) {
        const bytes = readFileSync(path('archiwum-analiz/' + name))
        let report
        try {
            report = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''))
        } catch {
            continue
        }
        const at = Date.parse(report?.at)
        if (!Array.isArray(report?.symbols) || !report.symbols.includes(symbol) || !(at < +now)) continue
        if (!best || at > best.time) {
            best = { time: at, snapshot: { file: 'archiwum-analiz/' + name,
                sha256: createHash('sha256').update(bytes).digest('hex'), at: report.at } }
        }
    }
    return best?.snapshot ?? null
}

// Zdarzenie 'analiza': nazwa pliku w archiwum-analiz i jego sha256 (treść zostaje w archiwum).
function logAnalysis(report) {
    const file = 'archiwum-analiz/' + new Date(report.at).toISOString().replaceAll(':', '-') + '.json'
    logEvent('analiza', { file, sha256: createHash('sha256').update(readFileSync(path(file))).digest('hex'),
        symbols: report.symbols, errors: report.errors ?? null })
}

function readStopStudies() {
    const saved = existsSync(path('test-stop.json')) ? json(path('test-stop.json')) : {}
    return saved.symbol ? { [saved.symbol + '/' + saved.benchmark]: saved } : saved
}

// Starsze migawki zostają na dysku. Nie przenoś wycofanych źródeł do panelu.
const retiredFields = new Set(['hyperliquid','perps','perp','funding','polymarket','prediction'])
export function encodePanel(data) {
    return JSON.stringify(data, (key, value) => retiredFields.has(key) ? undefined : value).replace(/</g, '\\u003c')
}

function renderPanel(snapshot = json(path('rynek.json'))) {
    const { paper, paperError, reviews, ...market } = snapshot
    // Wersja główna to folder projektu albo, po awansie w arenie, kopia pretendenta.
    const mainFolder = mainFolderOf(path('.'))
    const liveFile = join(mainFolder, 'portfel-5m.json')
    try { publishSessionQuotes(market.market, mainFolder) }
    catch (error) { console.error('Publikacja kursów 5 min · '+error.message) }
    const live = existsSync(liveFile) ? json(liveFile).view : null
    const retailDirectory = path('portfel-5m/detal')
    const retailReadAt = new Date()
    let retailTrial = null, retailObservation = null
    try { retailTrial = openRetailTrial(join(retailDirectory, 'proba')).summary() } catch {}
    try {
        const observation = openRetailJournal(join(retailDirectory, 'obserwacje')).observationAt(+retailReadAt, 'MU')
        if (observation) {
            const { buyPct, asOf, status, coverage } = observation
            retailObservation = { buyPct, asOf, status, coverage }
        }
    } catch {}
    const solPaused = existsSync(path('sol-wstrzymany.json'))
    const data = { ...market, koreaBoard:koreaDisplay(market.market,market.updated), usCalendar, usOptions:latest(snapshots(),Date.now()), usBoard:dailyBoard(market.market,market.cutoff), solPaused, livePortfolio: live, arena: arenaPanelView(path('.')), trials: trialView(market.trials),
        retailTrial, retailObservation, retailReadAt: retailReadAt.toISOString() }
    const template = readFileSync(path('widok.html'), 'utf8')
    const revision=createHash('sha256').update(template)
        .update(JSON.stringify([market.updated,solPaused,data.trials,data.arena,retailTrial,retailObservation])).digest('hex')
    data.panelVersion=revision
    const encoded = encodePanel(data)
    save('panel.html', template.replace('<!-- DANE -->', () => encoded))
    const revisionFile='panel-wersja.js', script='window.paperPanelVersion='+JSON.stringify(revision)+';\n'
    if(!existsSync(path(revisionFile)) || readFileSync(path(revisionFile),'utf8')!==script) save(revisionFile,script)
}

function panelQuote(symbol, quote, kospi) {
    const instrument = instruments[symbol]
    const relative = kospi && companies[symbol]?.currency === 'KRW' ? relativeSnapshot(quote.bars, kospi.bars) : null
    return {
        ...indicators(quote.bars), intraday: quote.intraday, source: quote.source, priceAudit: quote.priceAudit,
        currency: quote.currency, name: instrument?.name, unit: instrument?.unit, relativeKospi20: relative?.relative[20],
        series: quote.bars.slice(-255).map(bar => [bar.date, bar.close]),
    }
}

async function refresh(now, editTrials) {
    const [{ news, nextSession }, { watchX }, options] = await Promise.all([
        import('./odczyt.mjs'), import('./x.mjs'), import('./opcje.mjs'),
    ])
    const plan = existsSync(path(planFile)) ? readPlans(json, path) : null
    const windows = trialWindows(now)
    for (const [symbol, date] of Object.entries(plan ? planWindows(plan, now) : {})) {
        if (!windows[symbol] || date < windows[symbol]) windows[symbol] = date
    }
    const [{ cutoff, data, errors, fetchedAt }, latestNews, social] = await Promise.all([
        marketData(tickers, now, true, { windows }), news(observedStocks, 4, now), watchX(now),
    ])
    const previous = existsSync(path('rynek.json')) ? json(path('rynek.json')) : null
    const market = Object.fromEntries(tickers.filter(symbol => data[symbol])
        .map(symbol => [symbol, panelQuote(symbol, data[symbol], data[kospiSymbol])]))
    const research = existsSync(path('analiza.json')) ? json(path('analiza.json')) : null
    const trials = await updateTrials(data, new Date(), editTrials, { fetchedAt })
    options.recordOptionObservations(options.snapshotObservations(social))
    const optionFlow = options.recentOptions()
    const stopStudies = readStopStudies()
    const result = { updated: now.toISOString(), cutoff, market, startEquity: cashAtStart, research, trials,
        VIX: data.VIX, VXN: data.VXN, fear: data['Fear & Greed'],
        errors, latestNews, social, optionFlow, stopStudies,
        health: (() => {
            // Stan systemu dla paska statusu w panelu (tylko z wartości już policzonych w tym odświeżeniu).
            let chain
            try { chain = { ok: true, entries: auditTrail().length } } catch { chain = { ok: false, entries: null } }
            const rows = trials.opportunities ?? []
            const aiTimes = rows.map(row => Date.parse(row.assessment?.at)).filter(Number.isFinite)
            const lastSession = market.SPY?.date ?? cutoff
            return { updated: now.toISOString(),
                sources: { ok: Object.keys(market).length, total: tickers.length, missing: tickers.filter(symbol => !market[symbol]) },
                chain, lastAiAssessmentAt: aiTimes.length ? new Date(Math.max(...aiTimes)).toISOString() : null,
                pendingCount: rows.filter(row => row.signal && row.phase === 'oczekuje' && !row.nextOpen).length,
                deadline: lastSession ? new Date(regularOpen(nextSession(lastSession))).toISOString() : null,
                waitingFor: trials.waitingFor ?? null,
                revisionsAdded: Math.max(0, (trials.revisions?.count ?? 0) - (previous?.trials?.revisions?.count ?? 0)) }
        })(),
    }
    renderPanel(result)
    const marketText = JSON.stringify(result, null, 2)
    save('rynek.json', marketText)
    logRefresh(result, previous?.trials ?? null, marketText)
    if (plan && data.SPY) {
        const settled = settlePlans(plan, data)
        if (JSON.stringify(settled) !== JSON.stringify(plan)) save(planFile, JSON.stringify(settled, null, 2) + '\n')
        const view = planView(settled, planUniverse(observedStocks))
        console.log('Portfel AI · ' + view.equity.toFixed(2) + ' USD · otwarte ' + view.open.length + ' · plany ' + view.planned.length)
    }
    const show = (symbol, value) => value ? (value.name ?? symbol) + ' ' + value.close.toFixed(2) +
        ' (' + value.date + ', RSI ' + value.rsi.toFixed(0) + ')' : symbol + ' brak danych'
    console.log(Object.keys(market).length + '/' + tickers.length + ' notowań. ' +
        ['SPY', 'QQQ', 'SMH', 'MU', kospiSymbol].map(symbol => show(symbol, market[symbol])).join(' | '))
    console.log('VIX ' + (data.VIX?.series.at(-1).join(' ') ?? 'brak danych') +
        ' | VXN ' + (data.VXN?.series.at(-1).join(' ') ?? 'brak danych') +
        ' | Fear & Greed ' + (result.fear ? result.fear.value + ' ' + result.fear.date : 'brak danych'))
    const { progress, targets } = trials
    const eligible=progress.evidence
    console.log('A/B/C · ' + trials.symbols.length + ' spółek · ' + eligible.settled + '/' + targets.settled +
        ' ocen do werdyktu (' + eligible.sessions + '/' + targets.sessions + ' sesji) · ' +
        eligible.rejected + '/' + targets.rejected + ' odrzuceń B (' +
        eligible.rejectedSessions + '/' + targets.rejectedSessions + ' sesji) · łącznie rozliczono ' + progress.settled +
        (trials.revisions.count ? ' · rewizje dostawcy: ' + trials.revisions.count : ''))
    if (Object.keys(errors).length) console.log(Object.keys(errors).join(' | '))
    console.log(path('panel.html'))
}

async function main() {
    const [command = 'pomoc', inputFile, ...extra] = process.argv.slice(2)
    if (command === 'usa') {
        const {usaCommand}=await import('./opcje-usa.mjs')
        return usaCommand(process.argv.slice(3),path)
    }
    if (command === 'arena') {
        if (inputFile === 'detal') {
            const { retailArenaCommand } = await import('./detal-arena.mjs')
            await retailArenaCommand(extra, path('.'))
        } else {
            const { arenaCommand } = await import('./arena.mjs')
            if (['nowy','start','stop','ocen'].includes(inputFile)) {
                const { withArenaMutation } = await import('./detal-arena.mjs')
                await withArenaMutation(path('.'), () => arenaCommand(process.argv.slice(3)))
            } else await arenaCommand(process.argv.slice(3))
        }
        if(['nowy','start','stop','ocen','detal'].includes(inputFile)&&existsSync(path('rynek.json'))) {
            try {await locked(()=>renderPanel())} catch(error) {if(error.code!=='EEXIST') throw error}
        }
        return
    }
    if (command === 'wzorce') {
        const { wzorceCommand } = await import('./wzorce.mjs')
        return wzorceCommand(process.argv.slice(3))
    }
    if (command === 'audyt-prob') {
        const events = auditTrail()
        const last = events.at(-1)
        console.log(JSON.stringify({ entries: events.length, lastHash: last?.hash ?? null,
            version: trialVersionView(last?.state.version) }, null, 2))
        return
    }
    if (command === 'opcje') {
        const { optionsCommand } = await import('./opcje.mjs')
        return optionsCommand(process.argv.slice(3))
    }
    if (['substack', 'substack-lista', 'substack-obserwuj'].includes(command)) {
        const { substackCommand } = await import('./substack.mjs')
        return substackCommand(command, process.argv.slice(3))
    }
    if (['x', 'x-lista', 'x-obserwuj'].includes(command)) {
        const { xCommand } = await import('./x.mjs')
        return xCommand(process.argv.slice(2))
    }
    if (['edge', 'fundamenty', 'filingi', 'wideo', 'material', 'test', 'test-stop', 'test-koszyk', 'test-kierunki'].includes(command)) {
        const { researchCommand } = await import('./raport.mjs')
        return researchCommand(process.argv.slice(2))
    }
    const actions = { ocena: (book, input, data, at) => registerAssessment(book, input, data, at, cashAtStart, cost, analysisSnapshot),
        prognoza: (book, input, _data, at) => addForecast(book, input, at),
        'wynik-prognozy': (book, input, _data, at) => resolveForecast(book, input, at) }
    const action = Object.hasOwn(actions, command) ? actions[command] : null
    if (!action && !['refresh', 'panel'].includes(command)) {
        const { readCommand } = await import('./odczyt.mjs')
        return readCommand(process.argv.slice(2))
    }
    if (extra.length || Boolean(inputFile) !== Boolean(action)) {
        throw new Error('Składnia: papier panel | ocena/prognoza/wynik-prognozy <plik.json lub ->')
    }
    const input = action ? json(inputFile === '-' ? 0 : inputFile) : null
    return locked(() => refresh(new Date(), action ? (book, data, at) => action(book, input, data, at) : null))
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    const argv = process.argv.slice(2)
    startRun(argv[0] ?? 'pomoc', argv.slice(1))
    main().then(() => endRun(process.exitCode ? 'blad' : 'ok', process.exitCode ? { error: 'kod wyjścia ' + process.exitCode } : {}), error => {
        console.error(error.message)
        process.exitCode = 1
        logEvent('blad', { where: 'main', message: errorText(error) })
        endRun('blad', { error: errorText(error) })
    })
}

export { renderPanel, panelQuote, rsi, sessionCutoff, marketData, indicators, download, json, path, stocks, tickers, observedStocks, researchSymbols,
    cashAtStart, cost, save, volatility, commitAnalysis, locked, readStopStudies, updateTrials, analysisSnapshot, archiveCandles, trialWindows,
    logRefresh, archiveMarket }
