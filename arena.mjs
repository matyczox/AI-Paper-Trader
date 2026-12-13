// Arena: wersja główna i do trzech pretendentów liczą się równolegle na tych samych sesjach.
// Ten plik jest SĘDZIĄ. Nie zmieniaj go w pretendencie: arena.mjs, intraday-engine.mjs, sesje.mjs i kierunek.mjs
// są plikami chronionymi (porównywane hashem z wersją główną przy starcie i przy każdej ocenie).
// Zależności: tylko node, kierunek.mjs i sesje.mjs. Siec i uruchamianie procesów tylko przez wstrzykiwane funkcje.
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { borrowFraction, fillPrice } from './kierunek.mjs'
import { isWeekday, nextDay, nyDate, regularClose, regularOpen } from './sesje.mjs'

// ---------- protokół (stałe sędziego; zmiana = zmiana hasha arena.mjs) ----------
export const protocol = Object.freeze({
    minSessions: 30,        // wspólne sesje potrzebne do awansu
    minTrades: 20,          // zamknięte transakcje pretendenta w tych sesjach
    maxMissing: 5,          // więcej pominiętych sesji = pretendent nieważny
    maxSessions: 90,        // po tylu wspólnych sesjach bez zaliczenia: odrzucony
    alpha: 0.05,            // dzielone przez liczbę aktywnych pretendentów
    maxDrawdownExtraPp: 2,  // dopuszczalne obsunięcie ponad wersję główną (p.p.)
    maxActive: 3,
    placeboDraws: 2000,
    seed: 20261123,
    initialUsd: 10_000,
    test: 'test znaków na tygodniowych sumach różnic (jednostronny, dokładny rozkład dwumianowy)',
})
export const protectedFiles = Object.freeze(['arena.mjs', 'intraday-engine.mjs', 'sesje.mjs', 'kierunek.mjs'])
const configJson = new Set(['x-obserwowane.json', 'hiper-obserwowane.json', 'substack-obserwowane.json', 'wariant.json'])
const configOther = new Set(['papier.cmd', 'widok.html', 'jak-to-dziala.html'])
const generated = new Set(['panel.html', 'WNIOSKI.md', 'BACKLOG.md'])
export const frozenName = name => !generated.has(name) &&
    (name.endsWith('.mjs') || name.endsWith('.md') || configJson.has(name) || configOther.has(name))
export const labels = { zaproponowany: 'zaproponowany', aktywny: 'aktywny', uniewazniony: 'unieważniony',
    odrzucony: 'odrzucony · nie wykazano', wycofany: 'wycofany', glowna: 'główna' }

const projectRoot = dirname(fileURLToPath(import.meta.url))
const validName = /^[a-z0-9][a-z0-9-]{0,47}$/
const bar = 300_000
const sha256 = data => createHash('sha256').update(data).digest('hex')
const readJson = file => JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''))
const round = (value, digits = 3) => Number.isFinite(value) ? Number(value.toFixed(digits)) : null
const sum = values => values.reduce((total, value) => total + value, 0)
const sessionDay = ms => nyDate.format(new Date(ms))
const stamp = () => new Date().toISOString()
const basicCalendar = { openDay: isWeekday, closeSession: regularClose }

function marketDays(first, last, openDay) {
    const days = []
    if (!Number.isFinite(Date.parse(first)) || !Number.isFinite(Date.parse(last))) return days
    for (let day = first; day <= last; day = nextDay(day)) if (openDay(day)) days.push(day)
    return days
}

// ---------- pliki: rejestr, stan ----------
const arenaDir = root => join(root, 'arena')
const logFile = root => join(arenaDir(root), 'arena.jsonl')
const stateFile = root => join(arenaDir(root), 'stan.json')
const resultFile = root => join(arenaDir(root), 'wyniki.json')

function writeAtomic(file, value) {
    mkdirSync(dirname(file), { recursive: true })
    const temp = file + '.' + process.pid + '.tmp'
    writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', 'utf8')
    renameSync(temp, file)
}
export function appendEvent(root, type, id, fields = {}, at = stamp()) {
    mkdirSync(arenaDir(root), { recursive: true })
    appendFileSync(logFile(root), JSON.stringify({ at, type, id, ...fields }) + '\n', 'utf8')
}
export function readEvents(root) {
    return existsSync(logFile(root)) ? readFileSync(logFile(root), 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)) : []
}
export function loadState(root) {
    return existsSync(stateFile(root)) ? readJson(stateFile(root)) :
        { version: 1, main: { id: 'glowny', folder: '.', since: null }, versions: {} }
}
const saveState = (root, state) => writeAtomic(stateFile(root), state)
const folderOf = (root, relativeFolder) => resolve(root, relativeFolder)
export function mainFolderOf(root) {
    return existsSync(stateFile(root)) ? folderOf(root, loadState(root).main.folder) : resolve(root)
}
export const counters = state => {
    const all = Object.values(state.versions).filter(row => row.startedAt)
    return { passed: all.filter(row => row.status === 'glowna' || row.promotedAt).length, total: all.length,
        active: all.filter(row => row.status === 'aktywny').length,
        rejected: all.filter(row => row.status === 'odrzucony').length,
        invalid: all.filter(row => row.status === 'uniewazniony').length,
        stopped: all.filter(row => row.status === 'wycofany' && !row.promotedAt && !row.wasMain).length }
}

// ---------- hashe ----------
export function hashFiles(folder, names) {
    return Object.fromEntries(names.map(name => [name, existsSync(join(folder, name)) ? sha256(readFileSync(join(folder, name))) : null]))
}
export const frozenSet = folder => readdirSync(folder, { withFileTypes: true })
    .filter(entry => entry.isFile() && frozenName(entry.name)).map(entry => entry.name).sort()
export const protectedDiff = (folder, mainFolder) => {
    const mine = hashFiles(folder, protectedFiles), theirs = hashFiles(mainFolder, protectedFiles)
    return protectedFiles.filter(name => mine[name] !== theirs[name])
}
// Zmiana pliku pretendenta po starcie: dodany, usunięty lub zmieniony plik z zamrożonego zestawu.
export function changedFiles(folder, frozen) {
    const now = hashFiles(folder, [...new Set([...Object.keys(frozen), ...frozenSet(folder)])])
    return Object.keys(now).filter(name => now[name] !== (frozen[name] ?? null)).sort()
}
// Koszty pobiera się z kodu silnika wersji głównej, żeby sędzia liczył placebo tą samą stawką.
export function engineCosts(folder) {
    const text = readFileSync(join(folder, 'intraday-engine.mjs'), 'utf8')
    const fee = Number(text.match(/const fee\s*=\s*([0-9.eE+-]+)/)?.[1])
    const slippage = Number(text.match(/const slippage\s*=\s*([0-9.eE+-]+)/)?.[1])
    if (!Number.isFinite(fee)) throw new Error('Sędzia nie odczytał kosztu (fee) z intraday-engine.mjs.')
    return { fee, slippage }
}

// ---------- księga wersji (format portfel-5m.json) ----------
export function readLedger(folder) {
    const file = join(folder, 'portfel-5m.json')
    const state = existsSync(file) ? readJson(file).engine : null
    const daily = (state?.daily ?? []).map(row => ({ day: row.day, equity: row.equity }))
    const trades = (state?.orders ?? []).filter(order => order.status === 'closed' && order.entry && order.exit)
        .map(order => ({ symbol: order.symbol, side: order.side, budget: order.budgetUsd,
            entryDay: order.entry.day, entryAt: Date.parse(order.entry.bar), entryPrice: order.entry.price,
            exitDay: order.exit.day, exitAt: Date.parse(order.exit.bar), exitPrice: order.exit.price,
            pnl: order.exit.pnl, reason: order.exit.reason }))
    return { exists: Boolean(state), daily, trades, maxDrawdown: state?.maxDrawdown ?? 0 }
}

// ---------- wspólne świece ----------
const candleDir = root => join(arenaDir(root), 'swiece')
function completeBars(rows, day, closeSession) {
    const open = regularOpen(day), count = (closeSession(day) - open) / bar
    return Array.isArray(rows) && rows.length === count && count > 0 &&
        [...rows].every((row, i) => row?.at === open + i * bar &&
            [row.open, row.high, row.low, row.close].every(value => Number.isFinite(value) && value > 0) &&
            row.low <= Math.min(row.open, row.close) && row.high >= Math.max(row.open, row.close))
}

export function loadCandles(root, { openDay, closeSession } = basicCalendar) {
    const days = {}, corrupt = []
    const dir = candleDir(root)
    for (const name of existsSync(dir) ? readdirSync(dir).sort() : []) {
        if (!/^\d{4}-\d{2}-\d{2}(\.uzup-[0-9a-f]+)?\.json$/.test(name)) continue
        let file
        try { file = readJson(join(dir, name)) } catch { corrupt.push(name); continue }
        if (file?.day !== name.slice(0, 10) || !Number.isFinite(Date.parse(file.day)) ||
            !file.bars || sha256(JSON.stringify(file.bars)) !== file.sha256) { corrupt.push(name); continue }
        if (!openDay(file.day)) continue
        const target = days[file.day] ??= {}
        for (const [symbol, rows] of Object.entries(file.bars)) {
            if (completeBars(rows, file.day, closeSession)) target[symbol] ??= rows
        }
    }
    return { days, corrupt }
}
export const tradedOn = (ledgers, day) => [...new Set(ledgers.flatMap(ledger => ledger.trades
    .filter(trade => trade.entryDay <= day && day <= trade.exitDay).map(trade => trade.symbol)))]

// Zapis świec 5 min sesji: SPY, SMH i wszystkie instrumenty wskazane w symbols. Nie nadpisuje istniejącego pliku;
// brakujące później instrumenty trafiają do osobnego pliku <dzień>.uzup-<hash>.json.
export async function collectCandles(root, day, { symbols = [], fetcher, calendar } = {}) {
    calendar ??= await defaultCalendar()
    const { openDay, closeSession } = calendar
    if (!openDay(day)) return { saved: null, missing: [...new Set(['SPY', 'SMH', ...symbols])] }
    const have = loadCandles(root, calendar).days[day] ?? {}
    const want = [...new Set(['SPY', 'SMH', ...symbols])].filter(symbol => !have[symbol])
    if (!want.length) return { saved: null, missing: [] }
    const bars = {}
    for (const symbol of want) {
        try {
            const rows = fetcher ? await fetcher(symbol, day) : await yahooFetcher(symbol, day, closeSession)
            if (completeBars(rows, day, closeSession)) bars[symbol] = rows
        } catch { /* brak = ponowna próba przy następnej ocenie */ }
    }
    if (!Object.keys(bars).length) return { saved: null, missing: want }
    const hash = sha256(JSON.stringify(bars))
    const base = join(candleDir(root), day + '.json')
    const file = existsSync(base) || Object.keys(have).length ? join(candleDir(root), day + '.uzup-' + hash.slice(0, 8) + '.json') : base
    mkdirSync(candleDir(root), { recursive: true })
    writeFileSync(file, JSON.stringify({ day, fetchedAt: stamp(), sha256: hash, instruments: Object.keys(bars), bars }, null, 2) + '\n',
        { encoding: 'utf8', flag: 'wx' })
    return { saved: file, missing: want.filter(symbol => !bars[symbol]) }
}
// Pobieranie jak w runnerze (intraday-feed.decodeBars + papier.download); importy leniwe, bez cykli.
async function yahooFetcher(symbol, day, closeSession) {
    const [{ decodeBars }, { download }] = await Promise.all([import('./intraday-feed.mjs'), import('./papier.mjs')])
    const query = encodeURIComponent(symbol) + '?range=5d&interval=5m&includePrePost=false&events=div%2Csplits'
    for (const provider of ['https://query1.finance.yahoo.com/v8/finance/chart/', 'https://query2.finance.yahoo.com/v8/finance/chart/']) {
        try {
            const data = JSON.parse(await download(provider + query, { timeout: 10 }))
            const rows = decodeBars(data.chart?.result?.[0], symbol, Date.now(), [day], closeSession).byDay[day] ?? []
            if (completeBars(rows, day, closeSession)) return rows
        } catch { /* spróbuj drugiego źródła */ }
    }
    return null
}

// ---------- statystyka ----------
export function rng(seed) {
    let a = seed >>> 0
    return () => {
        a = (a + 0x6D2B79F5) >>> 0
        let t = a
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296
    }
}
export function signTest(values) {
    const wins = values.filter(value => value > 1e-9).length, losses = values.filter(value => value < -1e-9).length
    const total = wins + losses
    let term = 2 ** -total, p = 0
    for (let i = 0; i <= total; i++) { if (i >= wins) p += term; term *= (total - i) / (i + 1) }
    return { wins, losses, p: total ? Math.min(1, p) : 1 }
}
export const weekOf = day => {
    const t = Date.parse(day + 'T12:00:00Z')
    return new Date(t - ((new Date(t).getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10)
}
export function drawdownPp(returnsPct) {
    let curve = 0, peak = 0, worst = 0
    for (const value of returnsPct) { curve += value; peak = Math.max(peak, curve); worst = Math.max(worst, peak - curve) }
    return worst
}
export const tradePnl = (side, budget, entryPrice, exitPrice, entryDay, exitDay, fee) => {
    const cost = fillPrice(entryPrice, side, 'entry', fee)
    const shares = budget / (side === 'long' ? cost : entryPrice)
    const borrow = side === 'short' ? budget * borrowFraction(entryDay, exitDay) : 0
    return (side === 'long' ? 1 : -1) * shares * (fillPrice(exitPrice, side, 'exit', fee) - cost) - borrow
}

// Placebo: ta sama spółka, strona, kwota i liczba świec trzymania; losowa świeca wejścia w sesjach transakcji.
// Wejście po otwarciu świecy, wyjście po zamknięciu ostatniej świecy trzymania, te same koszty, bez stopów.
export function placebo(trades, candles, { fee, draws = protocol.placeboDraws, seed = protocol.seed, calendar = basicCalendar } = {}) {
    const usable = []
    let skipped = 0
    for (const trade of [...trades].sort((a, b) => a.symbol.localeCompare(b.symbol) || a.entryAt - b.entryAt)) {
        const days = marketDays(trade.entryDay, trade.exitDay, calendar.openDay)
        const complete = days[0] === trade.entryDay && days.at(-1) === trade.exitDay &&
            days.every(day => completeBars(candles.days[day]?.[trade.symbol], day, calendar.closeSession))
        if (!complete) { skipped++; continue }
        const rows = days.flatMap(day => candles.days[day][trade.symbol].map(row => ({ ...row, day })))
        const first = rows.findIndex(row => row.at === trade.entryAt), last = rows.findIndex(row => row.at === trade.exitAt)
        if (first < 0 || last < first) { skipped++; continue }
        usable.push({ trade, rows, length: last - first + 1 })
    }
    const random = rng(seed)
    const totals = new Array(draws).fill(0)
    for (let draw = 0; draw < draws; draw++) {
        for (const { trade, rows, length } of usable) {
            const k = Math.floor(random() * (rows.length - length + 1))
            const entry = rows[k], exit = rows[k + length - 1]
            totals[draw] += tradePnl(trade.side, trade.budget, entry.open, exit.close, entry.day, exit.day, fee)
        }
    }
    const actual = sum(usable.map(row => row.trade.pnl))
    const below = totals.filter(total => total < actual - 1e-9).length, equal = totals.filter(total => Math.abs(total - actual) <= 1e-9).length
    const sorted = [...totals].sort((a, b) => a - b)
    return { trades: usable.length, skipped, actualUsd: round(actual, 2), placeboMeanUsd: usable.length ? round(sum(totals) / draws, 2) : null,
        placebo5Usd: usable.length ? round(sorted[Math.floor(draws * 0.05)], 2) : null,
        placebo95Usd: usable.length ? round(sorted[Math.floor(draws * 0.95)], 2) : null,
        percentile: usable.length ? round((below + equal / 2) / draws * 100, 1) : null }
}

// ---------- wyniki dzienne, punkt odniesienia ----------
// Wynik dnia liczony od ostatniej sesji, w której obie strony mają wynik. Po pominiętej sesji następny dzień obejmuje
// więc obie sesje po obu stronach (pominięta sesja jest liczona raz, jako brak).
function resultOf(ledger, day, bothDays) {
    const index = ledger.daily.findIndex(row => row.day === day)
    const reference = bothDays.findLast(other => other < day)
    const base = reference ? ledger.daily.find(row => row.day === reference).equity : (ledger.daily[index - 1]?.equity ?? protocol.initialUsd)
    const pnl = ledger.daily[index].equity - base
    return { day, pnl, pct: pnl / base * 100, equity: ledger.daily[index].equity, base }
}
function exposure(trades, barsOfDay, base) {
    if (!barsOfDay?.length) return null
    let long = 0, short = 0
    for (const row of barsOfDay) {
        for (const trade of trades) {
            if (trade.entryAt <= row.at && row.at <= trade.exitAt) (trade.side === 'long' ? long += trade.budget : short += trade.budget)
        }
    }
    return { long: long / barsOfDay.length / base, short: short / barsOfDay.length / base }
}
function smhReturn(candles, day, earlier, closeSession) {
    const today = candles.days[day]?.SMH, previous = candles.days[earlier]?.SMH
    if (!completeBars(today, day, closeSession)) return null
    if (earlier && !completeBars(previous, earlier, closeSession)) return null
    const base = previous ? previous.at(-1).close : today[0].open
    return (today.at(-1).close / base - 1) * 100
}
const compound = percents => (percents.reduce((total, value) => total * (1 + value / 100), 1) - 1) * 100

function describe(ledger, label, common, candles, costs, calendar) {
    const days = common.map(row => row.day), set = new Set(days)
    const results = common.map(row => row[label])
    const trades = ledger.trades.filter(trade => set.has(trade.exitDay))
    let scaled = 0, versionOnBenchmarkDays = 0
    const smh = []
    const missingBenchmarkDays = []
    let earlier = null
    for (const row of common) {
        const smhPct = smhReturn(candles, row.day, earlier, calendar.closeSession)
        earlier = row.day
        const spy = candles.days[row.day]?.SPY
        if (smhPct === null || !completeBars(spy, row.day, calendar.closeSession)) {
            missingBenchmarkDays.push(row.day)
            continue
        }
        const exp = exposure(ledger.trades, spy, row[label].base)
        smh.push(smhPct)
        scaled += smhPct * (exp.long - exp.short)
        versionOnBenchmarkDays += row[label].pct
    }
    const scaledDays = smh.length
    return { sessions: days.length, returnPct: round(compound(results.map(row => row.pct)), 3),
        pnlUsd: round(sum(results.map(row => row.pnl)), 2), drawdownPp: round(drawdownPp(results.map(row => row.pct)), 3),
        trades: trades.length, smhPct: scaledDays ? round(compound(smh), 3) : null,
        smhScaledPp: scaledDays ? round(scaled, 3) : null,
        vsSmhPp: scaledDays ? round(versionOnBenchmarkDays - scaled, 3) : null, benchmarkSessions: scaledDays, missingBenchmarkDays,
        placebo: placebo(trades, candles, { fee: costs.fee, calendar }),
        priceMismatch: trades.filter(trade => {
            const check = (price, at, day) => {
                const row = candles.days[day]?.[trade.symbol]?.find(item => item.at === at)
                return row ? price < row.low * 0.997 || price > row.high * 1.003 : false
            }
            return check(trade.entryPrice, trade.entryAt, trade.entryDay) || check(trade.exitPrice, trade.exitAt, trade.exitDay)
        }).length }
}

// Porównanie jednego pretendenta z wersją główną na wspólnych sesjach od `from`.
export function compare({ main, challenger, from, candles, costs, active = 1, calendar = basicCalendar }) {
    const candleDays = Object.keys(candles.days).sort()
    const observedDays = [...new Set([...main.daily.map(row => row.day), ...challenger.daily.map(row => row.day), ...candleDays])].sort()
    const last = observedDays.at(-1)
    const allDays = [...new Set([...observedDays, ...marketDays(from, last, calendar.openDay)])].sort()
    const common = [], skipped = []
    let pending = null
    const mainDays = new Set(main.daily.map(row => row.day)), challengerDays = new Set(challenger.daily.map(row => row.day))
    const bothDays = allDays.filter(day => mainDays.has(day) && challengerDays.has(day))
    for (const day of allDays.filter(day => day >= from)) {
        const hasMain = mainDays.has(day), hasChallenger = challengerDays.has(day)
        if (!hasMain || !hasChallenger) {
            // Najnowszy dzień, którego jedna strona jeszcze nie rozliczyła, czeka (nie jest brakiem).
            if (day === last && (hasMain || hasChallenger)) { pending = day; continue }
            skipped.push({ day, reason: !hasMain && !hasChallenger ? 'obie strony bez wyniku' : !hasMain ? 'brak wyniku wersji głównej' : 'brak wyniku pretendenta' })
            continue
        }
        const m = resultOf(main, day, bothDays), c = resultOf(challenger, day, bothDays)
        common.push({ day, main: m, challenger: c, diff: c.pct - m.pct })
    }
    const diffs = common.map(row => row.diff)
    const weeks = {}
    for (const row of common) weeks[weekOf(row.day)] = (weeks[weekOf(row.day)] ?? 0) + row.diff
    const weekly = Object.entries(weeks).sort().map(([week, total]) => ({ week, diffPp: round(total, 4) }))
    const test = signTest(weekly.map(row => row.diffPp))
    const sumDiff = sum(diffs), best = diffs.length ? Math.max(...diffs) : 0
    const mine = describe(challenger, 'challenger', common, candles, costs, calendar)
    const theirs = describe(main, 'main', common, candles, costs, calendar)
    const coverage = {benchmarkSessions: mine.benchmarkSessions, requiredBenchmarkSessions: common.length,
        missingBenchmarkDays: mine.missingBenchmarkDays, challengerPlaceboTrades: mine.placebo.trades, challengerTrades: mine.trades,
        mainPlaceboTrades: theirs.placebo.trades, mainTrades: theirs.trades}
    const benchmark = common.length > 0 && coverage.benchmarkSessions === coverage.requiredBenchmarkSessions
    const placeboReady = coverage.challengerPlaceboTrades === coverage.challengerTrades && coverage.mainPlaceboTrades === coverage.mainTrades
    coverage.ready = benchmark && placeboReady
    const threshold = protocol.alpha / Math.max(1, active)
    const conditions = {
        sesje: common.length >= protocol.minSessions,
        transakcje: mine.trades >= protocol.minTrades,
        sredniaDodatnia: diffs.length > 0 && sumDiff / diffs.length > 0,
        bezNajlepszegoDnia: diffs.length > 0 && sumDiff - best > 0,
        testTygodni: test.p <= threshold,
        obsuniecie: mine.drawdownPp <= theirs.drawdownPp + protocol.maxDrawdownExtraPp,
        braki: skipped.length <= protocol.maxMissing,
        benchmark,
        placebo: placeboReady,
    }
    return { from, through: common.at(-1)?.day ?? null, pendingDay: pending, commonSessions: common.length, skipped,
        missing: skipped.length, meanDiffPp: diffs.length ? round(sumDiff / diffs.length, 4) : null, sumDiffPp: round(sumDiff, 4),
        sumWithoutBestPp: round(sumDiff - best, 4), bestDayPp: round(best, 4), weekly,
        weeklyTest: { ...test, p: round(test.p, 5), threshold: round(threshold, 5), active },
        challenger: mine, main: theirs, coverage, conditions, passed: Object.values(conditions).every(Boolean) }
}

// ---------- WNIOSKI.md (jedyna automatyczna zmiana tego pliku) ----------
function appendConclusion(root, key, title, body) {
    const file = join(root, 'WNIOSKI.md')
    const previous = existsSync(file) ? readFileSync(file, 'utf8') : ''
    const tag = '<!-- arena ' + key + ' -->'
    if (previous.includes(tag)) return false
    appendFileSync(file, (previous && !previous.endsWith('\n') ? '\n' : '') + '\n' + tag + '\n## ' + nyDate.format(new Date()) + ' — arena: ' + title + '\n\n' + body + '\n', 'utf8')
    return true
}
const pp = value => value === null || value === undefined ? '—' : (value > 0 ? '+' : '') + value.toFixed(2).replace('.', ',') + ' pp'
function summary(version, result) {
    return 'Hipoteza: ' + version.hypothesis + '. Zmiana: ' + (version.change ?? '—') + '. ' + result.commonSessions + ' sesji wspólnych (pominięto ' + result.missing +
        '), ' + result.challenger.trades + ' zamkniętych transakcji pretendenta. Średnia różnica dzienna ' + pp(result.meanDiffPp) +
        ', suma ' + pp(result.sumDiffPp) + ', bez najlepszego dnia ' + pp(result.sumWithoutBestPp) + '. Test znaków na tygodniach: ' +
        result.weeklyTest.wins + ' dodatnich i ' + result.weeklyTest.losses + ' ujemnych, p = ' + result.weeklyTest.p + ' przy progu ' + result.weeklyTest.threshold +
        '. Obsunięcie ' + result.challenger.drawdownPp + ' pp wobec ' + result.main.drawdownPp + ' pp wersji głównej. Wynik ' + result.challenger.returnPct +
        '% wobec ' + result.main.returnPct + '% wersji głównej; wobec SMH ' + pp(result.challenger.vsSmhPp) + '; percentyl placebo ' +
        (result.challenger.placebo.percentile ?? '—') + '.'
}

// ---------- uruchamianie runnerów ----------
export function stopRunner(folder) {
    if (process.env.ARENA_TEST_NO_RUNNER) return false
    try { process.kill(readJson(join(folder, '.portfel-5m.lock')).pid); return true } catch { return false }
}
export function startRunner(folder) {
    if (process.env.ARENA_TEST_NO_RUNNER) return Promise.resolve('pominięto (tryb testowy)')
    return new Promise(done => execFile(process.execPath, [join(folder, 'portfel-intraday.mjs'), 'start'],
        { cwd: folder, windowsHide: true }, (error, out, err) => done((out || err || error?.message || '').trim())))
}
export async function startActiveRunners(root) {
    const state = loadState(root), lines = []
    const folders = [...(state.main.folder === '.' ? [] : [[state.main.id, state.main.folder]]),
        ...Object.values(state.versions).filter(row => row.status === 'aktywny').map(row => [row.id, row.folder])]
    for (const [id, folder] of folders) lines.push(id + ': ' + await startRunner(folderOf(root, folder)))
    return lines
}

// ---------- polecenia ----------
function defaultCalendar() {
    return import('./portfel-intraday.mjs').then(({ openDay, reviewStart, firstDay, closeSession }) => ({ openDay, reviewStart, firstDay, closeSession }))
}
export async function firstUnstartedSession(now, calendar) {
    const { openDay, reviewStart, firstDay } = calendar
    for (let day = nyDate.format(new Date(+now)), n = 0; n < 15; day = nextDay(day), n++) {
        if (day >= firstDay && openDay(day) && reviewStart(day) > +now) return day
    }
    throw new Error('Nie znaleziono najbliższej sesji.')
}

export async function arenaNew(root, id, hypothesis, change, { ownData = false } = {}) {
    const state = loadState(root)
    if (!validName.test(id ?? '') || id === 'glowny' || !hypothesis?.trim() || !change?.trim()) {
        throw new Error('Składnia: papier arena nowy ID "hipoteza" "co zmieniam" [--wlasne-dane] · ID: do 48 małych liter, cyfr i myślników.')
    }
    if (state.versions[id]) throw new Error('Wersja już istnieje w arenie: ' + id)
    const { copyVariant } = await import('./warianty.mjs')
    const target = copyVariant({ root: join(root, 'warianty'), source: folderOf(root, state.main.folder), id, hypothesis,
        parent: state.main.id, extraFiles: ownData ? ['analiza.json'] : [],
        manifest: { arena: true, change: change.trim(), ownData, sharedData: ownData ? null : relative(join(root, 'warianty', 'wariant-' + id), root).replaceAll('\\', '/') || '.' } })
    state.versions[id] = { id, folder: relative(root, target).replaceAll('\\', '/'), status: 'zaproponowany', hypothesis: hypothesis.trim(),
        change: change.trim(), ownData, proposedAt: stamp() }
    saveState(root, state)
    appendEvent(root, 'zaproponowany', id, { hypothesis: hypothesis.trim(), change: change.trim(), ownData, folder: state.versions[id].folder, base: state.main.id })
    return state.versions[id]
}

export async function arenaStart(root, id, { now = new Date(), calendar, runner = startRunner } = {}) {
    const state = loadState(root), version = state.versions[id]
    if (!version) throw new Error('Nie ma takiego pretendenta: ' + id)
    if (version.status !== 'zaproponowany') throw new Error('Start możliwy tylko dla statusu „zaproponowany” (jest: ' + labels[version.status] + ').')
    if (counters(state).active >= protocol.maxActive) throw new Error('Limit ' + protocol.maxActive + ' aktywnych pretendentów.')
    const folder = folderOf(root, version.folder), mainFolder = folderOf(root, state.main.folder)
    const diff = protectedDiff(folder, mainFolder)
    if (diff.length) throw new Error('Odmowa startu: plik chroniony różni się od wersji głównej: ' + diff.join(', ') +
        '. Miarka (sędzia, silnik, koszty, kalendarz) musi być identyczna.')
    const startDay = await firstUnstartedSession(now, calendar ?? await defaultCalendar())
    const manifestFile = join(folder, 'wariant.json')
    writeFileSync(manifestFile, JSON.stringify({ ...readJson(manifestFile), startedAt: now.toISOString(), startDay }, null, 2) + '\n', 'utf8')
    const frozen = hashFiles(folder, frozenSet(folder))
    Object.assign(version, { status: 'aktywny', startedAt: now.toISOString(), startDay, compareFrom: startDay, frozen,
        mainAtStart: hashFiles(mainFolder, frozenSet(mainFolder)) })
    saveState(root, state)
    appendEvent(root, 'start', id, { startDay, files: Object.keys(frozen).length, frozenSha256: sha256(JSON.stringify(frozen)), attempt: counters(state).total })
    return { version, runner: await runner(folder) }
}

export function arenaStop(root, id, reason) {
    const state = loadState(root), version = state.versions[id]
    if (!version) throw new Error('Nie ma takiego pretendenta: ' + id)
    if (!reason?.trim()) throw new Error('Składnia: papier arena stop ID "powód"')
    if (!['zaproponowany', 'aktywny'].includes(version.status)) throw new Error('Nie można zatrzymać statusu: ' + labels[version.status])
    if (version.status === 'aktywny') stopRunner(folderOf(root, version.folder))
    Object.assign(version, { status: 'wycofany', endedAt: stamp(), reason: reason.trim() })
    saveState(root, state)
    appendEvent(root, 'wycofany', id, { reason: reason.trim() })
    return version
}

function promote(root, state, id, result, day) {
    const version = state.versions[id], old = state.main
    const oldFolder = folderOf(root, old.folder)
    appendEvent(root, 'awans', id, { folder: version.folder, previousMain: old.id, previousFolder: old.folder, sessions: result.commonSessions,
        meanDiffPp: result.meanDiffPp, p: result.weeklyTest.p })
    state.versions[old.id] = { ...(state.versions[old.id] ?? {}), id: old.id, folder: old.folder, status: 'wycofany', wasMain: true,
        endedAt: stamp(), reason: 'awans pretendenta ' + id, hypothesis: state.versions[old.id]?.hypothesis ?? 'wersja główna' }
    appendEvent(root, 'wycofany', old.id, { reason: 'awans pretendenta ' + id, folder: old.folder })
    stopRunner(oldFolder)
    Object.assign(version, { status: 'glowna', promotedAt: stamp(), endedAt: null })
    state.main = { id, folder: version.folder, since: stamp(), previous: old.id }
    for (const other of Object.values(state.versions).filter(row => row.status === 'aktywny')) {
        other.compareFrom = [other.compareFrom, nextDay(day ?? result.through), version.startDay].filter(Boolean).sort().at(-1)
    }
    appendConclusion(root, 'awans ' + id + ' ' + result.through, id + ' awansowany na wersję główną', summary(version, result))
}

export async function arenaEvaluate(root, { fetcher, now = new Date() } = {}) {
    const calendar = await defaultCalendar()
    const state = loadState(root)
    const mainFolder = folderOf(root, state.main.folder)
    const costs = engineCosts(mainFolder)
    const mainLedger = readLedger(mainFolder)
    const active = Object.values(state.versions).filter(row => row.status === 'aktywny').sort((a, b) => a.id.localeCompare(b.id))
    const ledgers = Object.fromEntries(active.map(row => [row.id, readLedger(folderOf(root, row.folder))]))
    // 1. wspólne świece zamkniętych sesji
    const closedDays = [...new Set([mainLedger, ...Object.values(ledgers)].flatMap(ledger => ledger.daily.map(row => row.day)))]
        .filter(day => day >= (active.map(row => row.compareFrom).sort()[0] ?? '9999')).sort()
    const fetched = []
    const recent = nyDate.format(new Date(+now - 8 * 86_400_000))
    // Yahoo oddaje świece 5 min tylko z ostatnich 5 dni, starszych sesji nie ma sensu pobierać.
    for (const day of closedDays.filter(day => day >= recent)) {
        const result = await collectCandles(root, day, { symbols: tradedOn([mainLedger, ...Object.values(ledgers)], day), fetcher, calendar })
        if (result.saved) fetched.push(day)
    }
    const candles = loadCandles(root, calendar)
    // 2. unieważnienia
    const verdicts = [], evaluated = []
    for (const version of active) {
        const folder = folderOf(root, version.folder)
        const bad = protectedDiff(folder, mainFolder), edited = changedFiles(folder, version.frozen)
        if (bad.length || edited.length) {
            const reason = bad.length ? 'zmieniony plik chroniony: ' + bad.join(', ') : 'zmieniony plik po starcie: ' + edited.join(', ')
            verdicts.push({ version, type: 'uniewazniony', reason })
        } else evaluated.push(version)
    }
    // 3. porównania
    const results = {}
    const activeCount = evaluated.length
    for (const version of evaluated) {
        const result = compare({ main: mainLedger, challenger: ledgers[version.id], from: version.compareFrom, candles, costs, active: activeCount, calendar })
        results[version.id] = result
        result.mainChanged = Object.keys(version.mainAtStart ?? {}).length ?
            Object.entries(hashFiles(mainFolder, frozenSet(mainFolder))).filter(([name, hash]) => version.mainAtStart[name] !== hash).map(([name]) => name) : []
        if (result.missing > protocol.maxMissing) verdicts.push({ version, type: 'uniewazniony', reason: 'braki danych: ' + result.missing + ' pominiętych sesji (limit ' + protocol.maxMissing + ')', result })
    }
    // 4. zapis ocen i decyzje
    const stamped = now.toISOString()
    for (const version of evaluated) {
        const r = results[version.id]
        appendEvent(root, 'ocena', version.id, { through: r.through, sessions: r.commonSessions, missing: r.missing, trades: r.challenger.trades,
            meanDiffPp: r.meanDiffPp, sumDiffPp: r.sumDiffPp, sumWithoutBestPp: r.sumWithoutBestPp, p: r.weeklyTest.p, threshold: r.weeklyTest.threshold,
            drawdownPp: r.challenger.drawdownPp, mainDrawdownPp: r.main.drawdownPp, vsSmhPp: r.challenger.vsSmhPp,
            placeboPercentile: r.challenger.placebo.percentile, coverage: r.coverage, conditions: r.conditions, passed: r.passed }, stamped)
        version.last = { through: r.through, sessions: r.commonSessions, passed: r.passed }
    }
    const outcomes = []
    for (const { version, type, reason, result } of verdicts) {
        stopRunner(folderOf(root, version.folder))
        Object.assign(version, { status: 'uniewazniony', endedAt: stamped, reason })
        appendEvent(root, 'uniewazniony', version.id, { reason }, stamped)
        appendConclusion(root, 'uniewazniony ' + version.id, version.id + ' unieważniony', 'Hipoteza: ' + version.hypothesis + '. Zmiana: ' + (version.change ?? '—') + '. Powód: ' + reason + '.' +
            (result ? ' ' + summary(version, result) : ''))
        outcomes.push({ id: version.id, outcome: 'uniewazniony', reason })
    }
    const invalidIds = new Set(verdicts.map(row => row.version.id))
    const passers = evaluated.filter(version => !invalidIds.has(version.id) && results[version.id].passed)
        .sort((a, b) => results[b.id].meanDiffPp - results[a.id].meanDiffPp)
    if (passers.length) {
        const winner = passers[0]
        promote(root, state, winner.id, results[winner.id], results[winner.id].through)
        outcomes.push({ id: winner.id, outcome: 'awans' })
    }
    for (const version of evaluated.filter(row => !invalidIds.has(row.id) && row.status === 'aktywny')) {
        const r = results[version.id]
        if (r.commonSessions >= protocol.maxSessions && r.coverage.ready) {
            stopRunner(folderOf(root, version.folder))
            Object.assign(version, { status: 'odrzucony', endedAt: stamped, reason: 'nie wykazano' })
            appendEvent(root, 'odrzucony', version.id, { reason: 'nie wykazano', sessions: r.commonSessions }, stamped)
            appendConclusion(root, 'odrzucony ' + version.id, version.id + ' odrzucony · nie wykazano', summary(version, r))
            outcomes.push({ id: version.id, outcome: 'odrzucony' })
        }
    }
    saveState(root, state)
    const main = evaluated.length ? results[evaluated[0].id].main : null
    const output = { at: stamped, mainId: state.main.id, fetchedCandles: fetched, corruptCandles: candles.corrupt, main, challengers: results, outcomes }
    writeAtomic(resultFile(root), output)
    return output
}

// ---------- widok ----------
export function arenaView(root) {
    if (!existsSync(stateFile(root))) return null
    try {
        const state = loadState(root)
        const results = existsSync(resultFile(root)) ? readJson(resultFile(root)) : null
        const count = counters(state)
        const rows = Object.values(state.versions).filter(row => row.startedAt || row.status === 'zaproponowany').map(row => {
            const r = results?.challengers?.[row.id]
            return { id: row.id, status: row.status, label: labels[row.status] ?? row.status, sessions: r?.commonSessions ?? row.last?.sessions ?? null,
                target: protocol.minSessions, returnPct: r?.challenger.returnPct ?? null, vsSmhPp: r?.challenger.vsSmhPp ?? null,
                placebo: r?.challenger.placebo.percentile ?? null, diffPp: r?.sumDiffPp ?? null, coverage: r?.coverage ?? null }
        })
        const main = results?.main
        return { updatedAt: results?.at ?? null, main: { id: state.main.id, returnPct: main?.returnPct ?? null, vsSmhPp: main?.vsSmhPp ?? null,
            placebo: main?.placebo?.percentile ?? null }, counter: count, rows }
    } catch { return null }
}

export async function arenaCommand(args, { root = projectRoot, now = new Date() } = {}) {
    const [action = 'stan', ...rest] = args
    const flag = name => rest.includes(name)
    const plain = rest.filter(arg => !arg.startsWith('--'))
    if (action === 'nowy') {
        const version = await arenaNew(root, plain[0], plain[1], plain[2], { ownData: flag('--wlasne-dane') })
        console.log('Pretendent ' + version.id + ' · kopia w ' + version.folder + ' · status: zaproponowany.')
        console.log('Zmień pliki w kopii, potem: papier arena start ' + version.id)
        return
    }
    if (action === 'start') {
        if (plain.length !== 1) throw new Error('Składnia: papier arena start ID')
        const { version, runner } = await arenaStart(root, plain[0], { now })
        console.log('Pretendent ' + version.id + ' zamrożony · pierwsza wspólna sesja ' + version.startDay + ' · ' + Object.keys(version.frozen).length + ' plików z hashem.')
        if (runner) console.log(runner)
        return
    }
    if (action === 'stop') {
        const version = arenaStop(root, plain[0], plain[1])
        console.log('Pretendent ' + version.id + ' wycofany.')
        return
    }
    if (action === 'uruchom') {
        for (const line of await startActiveRunners(root)) console.log(line)
        return
    }
    if (action === 'ocen') {
        const out = await arenaEvaluate(root, { now })
        if (out.fetchedCandles.length) console.log('Zapisano świece: ' + out.fetchedCandles.join(', '))
        if (out.corruptCandles.length) console.log('Uszkodzone pliki świec (pominięte): ' + out.corruptCandles.join(', '))
        for (const [id, r] of Object.entries(out.challengers)) {
            console.log(id + ' · sesje ' + r.commonSessions + '/' + protocol.minSessions + ' · pominięte ' + r.missing + ' · transakcje ' + r.challenger.trades +
                ' · średnia różnica ' + pp(r.meanDiffPp) + ' · p ' + r.weeklyTest.p + ' (próg ' + r.weeklyTest.threshold + ') · placebo ' + (r.challenger.placebo.percentile ?? '—') +
                ' · ' + (r.passed ? 'ZALICZONY' : 'niezaliczony: ' + Object.entries(r.conditions).filter(([, ok]) => !ok).map(([name]) => name).join(', ')))
        }
        for (const row of out.outcomes) console.log('Wynik: ' + row.id + ' · ' + row.outcome + (row.reason ? ' · ' + row.reason : ''))
        if (!Object.keys(out.challengers).length && !out.outcomes.length) console.log('Brak aktywnych pretendentów do oceny.')
        return
    }
    if (action === 'lista') {
        const state = loadState(root)
        console.log('Wersja główna: ' + state.main.id + ' (' + state.main.folder + ')')
        for (const row of Object.values(state.versions)) console.log(row.id + ' · ' + (labels[row.status] ?? row.status) + ' · ' + (row.startDay ? 'start ' + row.startDay + ' · ' : '') + row.hypothesis)
        return
    }
    if (action === 'stan') {
        const view = arenaView(root)
        if (flag('--json')) { console.log(JSON.stringify(view ?? { arena: null }, null, 2)); return }
        if (!view) { console.log('Arena jeszcze nie używana.'); return }
        console.log('Wersja główna: ' + view.main.id + ' · zaliczone ' + view.counter.passed + ' z ' + view.counter.total +
            ' (aktywne ' + view.counter.active + ', odrzucone ' + view.counter.rejected + ', unieważnione ' + view.counter.invalid + ', wycofane ' + view.counter.stopped + ')')
        for (const row of view.rows) console.log([row.id, row.label, 'sesje ' + (row.sessions ?? '—') + '/' + row.target, 'wynik ' + (row.returnPct ?? '—') + '%',
            'SMH ' + pp(row.vsSmhPp), 'placebo ' + (row.placebo ?? '—'), 'różnica ' + pp(row.diffPp)].join(' · '))
        return
    }
    throw new Error('Składnia: papier arena nowy | start | stop | stan | ocen | lista | uruchom')
}
