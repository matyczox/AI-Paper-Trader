import { existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { nyDate, regularOpen } from './sesje.mjs'
import { simulateTrials, trialFee, trialSymbols } from './proby.mjs'
import { openNewsJournal } from './intraday-news-journal.mjs'

const root = fileURLToPath(new URL('.', import.meta.url))
const read = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
const candleMs = 300_000

function trialPreview(market, symbols, day, now, opening) {
    const previous = market?.SPY?.date
    if (!previous || previous >= day) return null
    const archivePath = join(root, 'archiwum-swiec', previous + '.json')
    if (!existsSync(archivePath)) return null
    const archive = read(archivePath)
    const book = read(join(root, 'proby.json'))
    const first = nyDate.format(new Date(book.startedAt))
    const instruments = [...trialSymbols, 'SMH', 'SPY']
    const latest = instruments.map(symbol => symbols[symbol]?.bars?.findLast(bar => bar.at + candleMs <= now)?.at)
    if (!latest.every(Number.isFinite)) return null
    const common = Math.min(...latest)
    const series = Object.fromEntries(instruments.map(symbol => [symbol,
        new Map(symbols[symbol].bars.map(bar => [bar.at, bar]))]))
    const previewMarks = []
    for (let at = opening; at <= common; at += candleMs) {
        const prices = Object.fromEntries(instruments.map(symbol => [symbol, series[symbol].get(at)?.close]))
        if (Object.values(prices).every(price => Number.isFinite(price) && price > 0)) {
            previewMarks.push({ at: new Date(at + candleMs).toISOString(), prices })
        }
    }
    const data = {} 
    for (const symbol of instruments) {
        const bars = archive.bars?.[symbol]
        const session = symbols[symbol]?.bars
        const mark = series[symbol].get(common)
        if (!bars?.length || bars[0].date > first || bars.at(-1).date !== previous ||
            session?.[0]?.at !== opening || !(session[0].open > 0) || !(mark?.close > 0)) return null
        data[symbol] = { bars: [...bars, { date: day, open: session[0].open, close: mark.close }],
            dividends: archive.dividends?.[symbol] ?? [] }
    }
    const result = simulateTrials(book, data, 10_000, trialFee, new Date(now), { previewDay: day, previewMarks })
    return result.preview ? { at: new Date(common + candleMs).toISOString(), variants: result.preview, curve: result.previewCurve } : null
}

function portfolioOutlook(mainFolder, day) {
    const file = join(mainFolder, 'portfel-5m.json')
    if (!existsSync(file)) return null
    const last = read(file).engine?.log?.at(-1)
    if (last?.day !== day || !last.decision) return null
    const { notes, passed } = last.decision
    const paragraphs = notes?.trim().split(/\n\s*\n/) ?? []
    return { at: last.submittedAt ?? last.at, summary: paragraphs[0] ?? '',
        check: paragraphs.length > 1 ? paragraphs.at(-1) : null,
        candidates: (passed ?? []).slice(0, 3).map(({id, side, reason}) => ({symbol:id, side, reason})) }
}

let cachedNews
function sessionHeadlines(mainFolder, now) {
    const file = join(mainFolder, 'portfel-5m', 'newsy.jsonl')
    const modified = statSync(file, { throwIfNoEntry: false })?.mtimeMs
    if (!modified) return null
    if (!cachedNews || cachedNews.file !== file || cachedNews.modified !== modified) {
        const entries = openNewsJournal(file).at(now, { days: 7 }).reverse()
        const recent = new Map()
        for (const symbol of [...trialSymbols, 'Rynek']) {
            const matching = entries.filter(row => row.ids.includes(symbol) ||
                (symbol === 'Rynek' && row.kind === 'makro')).slice(0, 6)
            for (const row of matching) recent.set(row.id, row)
        }
        const at = [...recent.values()].map(row => row.accessibleAt).sort().at(-1) ?? null
        cachedNews = { file, modified, value: { at, items: [...recent.values()] } }
    }
    return cachedNews.value
}

export function publishSessionQuotes(market, mainFolder, now = Date.now()) {
    const day = nyDate.format(new Date(now))
    const candleFile = join(mainFolder, 'portfel-5m', 'swiece', day + '.json')
    const symbols = existsSync(candleFile) ? read(candleFile).symbols : {}
    const quotes = {}
    const opening = regularOpen(day)
    for (const [symbol, daily] of Object.entries(market ?? {})) {
        if (daily.date >= day || (daily.currency ?? 'USD') !== 'USD') continue
        const session = symbols[symbol]
        const bar = session?.bars?.findLast(row => row.at + candleMs <= now)
        if (!Number.isFinite(bar?.close) || bar.close <= 0) continue
        // A known split makes the older daily snapshot potentially incomparable.
        const splitSinceClose = Object.values(session.splits ?? {}).some(event =>
            nyDate.format(new Date(event.date * 1000)) > daily.date)
        quotes[symbol] = {
            points: session.bars.filter(row => row.at + candleMs <= now).slice(-24).map(row => row.close),
            price: bar.close,
            low: bar.low,
            volume: bar.volume,
            open: session.bars[0]?.at === opening ? session.bars[0].open : null,
            at: new Date(bar.at + candleMs).toISOString(),
            change: daily.close > 0 && !splitSinceClose ? bar.close / daily.close - 1 : null,
            referenceDay: daily.date,
        }
    }
    const file = join(root, 'panel-kursy.js')
    let trials = null
    try { trials = trialPreview(market, symbols, day, now, opening) }
    catch (error) { console.error('Wycena A/B/C · '+error.message) }
    let outlook = null
    try { outlook = portfolioOutlook(mainFolder, day) }
    catch (error) { console.error('Podgląd decyzji Sola · '+error.message) }
    let news = null
    try { news = sessionHeadlines(mainFolder, new Date(now)) }
    catch (error) { console.error('Newsy z sesji · '+error.message) }
    const payload = 'window.paperSessionQuotes=' + JSON.stringify({ day, quotes, trials, outlook, news }) + ';\n'
    if (existsSync(file) && readFileSync(file, 'utf8') === payload) return
    const temporary = file + '.' + process.pid + '.tmp'
    writeFileSync(temporary, payload, 'utf8')
    try { renameSync(temporary, file) }
    finally { rmSync(temporary, { force: true }) }
}

// Bridge the current session while the already-running portfolio keeps its loaded renderer.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url && process.argv[2] === 'watch') {
    const { mainFolderOf } = await import('./arena.mjs')
    const until = Date.now() + 7 * 3_600_000
    let previousVersion
    const publish = () => {
        try {
            const main = mainFolderOf(root)
            const now = Date.now()
            const day = nyDate.format(new Date(now))
            const marketFile = join(root, 'rynek.json')
            const files = [marketFile, join(root, 'proby.json'), join(main, 'portfel-5m.json'),
                join(main, 'portfel-5m', 'swiece', day + '.json'), join(main, 'portfel-5m', 'newsy.jsonl')]
            const version = [day, ...files.map(file => statSync(file, { throwIfNoEntry: false })?.mtimeMs)].join('|')
            if (version === previousVersion) return
            publishSessionQuotes(read(marketFile).market, main, now)
            previousVersion = version
        } catch (error) { console.error(error.message) }
    }
    publish()
    const timer = setInterval(() => {
        if (Date.now() >= until) clearInterval(timer)
        else publish()
    }, 1_000)
}
