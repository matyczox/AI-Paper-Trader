import { borrowFraction, borrowRate, breakoutSide, directionalReturn } from './kierunek.mjs'

const mean = xs => xs.reduce((sum, value) => sum + value, 0) / xs.length
const median = xs => {
    const sorted = [...xs].sort((a,b) => a - b)
    const middle = Math.floor(sorted.length / 2)
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function ema(values, n) {
    if (values.length < n) return []
    const result = [mean(values.slice(0, n))]
    for (const val of values.slice(n)) result.push(result.at(-1) + 2 / (n + 1) * (val - result.at(-1)))
    return result
}

function wilder(values, n) {
    if (values.length < n) return null
    return values.slice(n).reduce((last, val) => (last * (n - 1) + val) / n, mean(values.slice(0, n)))
}

function sharedDates(a, b) {
    const byDate = new Map(b.map(bar => [bar.date, bar]))
    return a.flatMap(bar => byDate.has(bar.date) ? [{ asset: bar, benchmark: byDate.get(bar.date) }] : [])
}

export function relativeSnapshot(asset, benchmark) {
    const dates = sharedDates(asset, benchmark)
    const actual = dates.at(-1)
    if (!actual || actual.asset.date !== asset.at(-1)?.date || actual.benchmark.date !== benchmark.at(-1)?.date) return null
    const relative = Object.fromEntries([5, 20, 63].map(period => {
        const initial = dates.at(-period - 1)
        return [period, initial ? (actual.asset.close / initial.asset.close) /
            (actual.benchmark.close / initial.benchmark.close) - 1 : null]
    }))
    const points = dates.slice(-64)
    const logReturn = key => points.slice(1).map((bar, i) => Math.log(bar[key].close / points[i][key].close))
    const a = logReturn('asset')
    const b = logReturn('benchmark')
    const aMean = mean(a), bMean = mean(b)
    const cross = a.reduce((sum, x, i) => sum + (x - aMean) * (b[i] - bMean), 0)
    const base = b.reduce((sum, x) => sum + (x - bMean) ** 2, 0)
    const beta = a.length === 63 && base > 0 ? cross / base : null
    return { date: actual.asset.date, relative, beta63: beta }
}

export function extendedTechnicals(bars, targets) {
    const close = bars.map(bar => bar.close)
    const ema12 = ema(close, 12)
    const ema26 = ema(close, 26)
    const macd = ema26.map((value, index) => ema12[index + 14] - value)
    const macdSignal = ema(macd, 9).at(-1) ?? null
    const last = bars.at(-1)
    const ranges = bars.slice(1).map((bar, i) => Math.max(bar.high - bar.low,
        Math.abs(bar.high - bars[i].close), Math.abs(bar.low - bars[i].close)))
    const atr = wilder(ranges, 14)
    return { date: last.date, close: last.close,
        fromHigh252: bars.length >= 252 ? last.close / Math.max(...bars.slice(-252).map(bar => bar.high)) - 1 : null,
        previousLow20: Math.min(...bars.slice(-21, -1).map(bar => bar.low)),
        atr14: atr, atrPct: atr / last.close, macd: macd.at(-1) ?? null, macdSignal,
        relatives: Object.fromEntries(Object.entries(targets).map(([name, data]) => [name,
            data ? relativeSnapshot(bars, data.bars) : null])),
    }
}

function summary(returns) {
    if (!returns.length) return { count: 0 }
    const edge = returns.map(row => row.asset - row.benchmark)
    return {
        count: returns.length,
        mean: mean(returns.map(row => row.asset)),
        median: median(returns.map(row => row.asset)),
        medianBenchmark: median(returns.map(row => row.benchmark)),
        medianExcess: median(edge),
        winRate: returns.filter(row => row.asset > 0).length / returns.length,
        beatsBenchmark: edge.filter(returnGap => returnGap > 0).length / edge.length,
        worst: Math.min(...returns.map(row => row.asset)),
        best: Math.max(...returns.map(row => row.asset)),
    }
}

export function breakoutTest(asset, sector, transactionCost) {
    const rows = sharedDates(asset, sector)
    const signals = rows.map((row, i) => i > 0 && row.asset.close > rows[i - 1].asset.high &&
        row.benchmark.close > rows[i - 1].benchmark.close)
    const fill = (entry, exit, field) => exit[field].close * (1 - transactionCost) /
        (entry[field].open * (1 + transactionCost)) - 1
    const study = Object.fromEntries([5, 20].map(horizon => {
        const chosen = []
        const dates = []
        const base = []
        let firstFree = 1
        for (let i = 1; i + horizon < rows.length; i++) {
            // Entry is the open immediately after the signal. The entry session counts as one.
            const entry = rows[i + 1]
            const exit = rows[i + horizon]
            const result = { asset: fill(entry, exit, 'asset'), benchmark: fill(entry, exit, 'benchmark') }
            if ((i - 1) % horizon === 0) base.push(result)
            if (!signals[i] || i < firstFree) continue
            firstFree = i + horizon
            dates.push({ signal: rows[i].asset.date, entry: entry.asset.date, exit: exit.asset.date, ...result })
            chosen.push(result)
        }
        return [horizon, { signal: summary(chosen), unconditional: summary(base), recentCases: dates.slice(-8) }]
    }))
    return {
        period: { from: rows[0]?.asset.date ?? null, through: rows.at(-1)?.asset.date ?? null, count: rows.length },
        definition: 'Sesja sygnału: zamknięcie akcji ponad maksimum poprzedniej sesji i wzrost SMH. Wejście następnego dnia na otwarciu. Wyjście na zamknięciu 5. lub 20. sesji. Okna bez nakładania, ten sam koszt dla akcji i SMH.',
        scope: 'Test warunku cenowego. Warunek fundamentalny, dywidendy i zmienne spready nie wchodzą do obliczeń.',
        study,
    }
}

function atrHistory(bars) {
    const ranges = bars.slice(1).map((bar, i) => Math.max(bar.high - bar.low,
        Math.abs(bar.high - bars[i].close), Math.abs(bar.low - bars[i].close)))
    const result = new Map()
    const period = 14
    if (ranges.length < period) return result
    let value = mean(ranges.slice(0, period))
    for (let i = period; i < bars.length; i++) {
        if (i > period) value = (13 * value + ranges[i - 1]) / period
        result.set(bars[i].date, value)
    }
    return result
}

function rng(seed) {
    return () => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
        return seed / 4294967296
    }
}

function samplePercentile(observed, opportunities, count, spacing, draws) {
    if (!count || !draws) return null
    const random = rng(147)
    const slots = opportunities.length - (count - 1) * (spacing - 1)
    let rank = 0
    for (let repetition = 0; repetition < draws; repetition++) {
        const sample = new Set()
        for (let j = slots - count; j < slots; j++) {
            const candidate = Math.floor(random() * (j + 1))
            sample.add(sample.has(candidate) ? j : candidate)
        }
        const comparison = mean([...sample].sort((a,b) => a - b).map((slot, i) =>
            opportunities[slot + i * (spacing - 1)].excess))
        if (comparison <= observed) rank++
    }
    return rank / draws
}

function blockInterval(cases, field, draws = 4000) {
    const groups = new Map()
    for (const row of cases) {
        const quarter = row.signal.slice(0, 4) + '-' + Math.ceil(Number(row.signal.slice(5, 7)) / 3)
        const block = groups.get(quarter) ?? { total: 0, count: 0 }
        block.total += row[field]
        block.count++
        groups.set(quarter, block)
    }
    const blocks = [...groups.values()]
    if (blocks.length < 4) return null
    const random = rng(171)
    const samples = Array.from({ length: draws }, () => {
        let sum = 0
        let n = 0
        for (let i = 0; i < blocks.length; i++) {
            const block = blocks[Math.floor(random() * blocks.length)]
            sum += block.total
            n += block.count
        }
        return sum / n
    }).sort((a,b) => a - b)
    return [samples[Math.floor(draws * .05)], samples[Math.floor(draws * .95)]]
}

function stopMetrics(cases) {
    if (!cases.length) return { count: 0 }
    const trail = cases.filter(row => row.stoppedAt !== null)
    const time = cases.map(row => row.time)
    const stop = cases.map(row => row.stop)
    const tail = xs => mean([...xs].sort((a,b) => a - b).slice(0, Math.ceil(xs.length * 0.1)))
    const timeTail = tail(time)
    const stopTail = tail(stop)
    return {
        count: cases.length, activated: trail.length, activationRate: trail.length / cases.length,
        activationBySession: Object.fromEntries([1,2,3,4,5].map(day =>
            [day, trail.filter(row => row.stoppedAt === day).length])),
        gaps: trail.filter(row => row.gap).length,
        missedRecoveries: trail.filter(row => row.time > row.stop).length,
        timeMean: mean(time), stopMean: mean(stop), meanDelta: mean(cases.map(row => row.delta)),
        timeWorst10: timeTail, stopWorst10: stopTail,
        tailImprovement: timeTail < 0 ? (stopTail - timeTail) / -timeTail : null,
        meanDelta90: blockInterval(cases, 'delta'),
    }
}

export function stopStudy(asset, benchmark, fee, slippage = 0.001) {
    const rows = sharedDates(asset, benchmark)
    const atr = atrHistory(asset)
    const hold = 5
    const multiplier = 2
    const net = (entry, exit) => exit * (1 - fee) / (entry * (1 + fee)) - 1
    const rule = (row, prev) => row.asset.close > prev.asset.high && row.benchmark.close > prev.benchmark.close
    const opportunities = (horizon) => rows.slice(1, Math.max(1, rows.length - horizon)).map((row, offset) => {
        const i = offset + 1
        const entry = rows[i + 1]
        const exit = rows[i + horizon]
        return { i, signal: row.asset.date, eligible: rule(row, rows[i - 1]),
            excess: net(entry.asset.open, exit.asset.close) - net(entry.benchmark.open, exit.benchmark.close) }
    })
    const spaced = (list, horizon) => {
        let next = 1
        return list.filter(row => {
            if (!row.eligible || row.i < next) return false
            next = row.i + horizon
            return true
        })
    }
    const horizons = Object.fromEntries(Array.from({ length: 20 }, (_, idx) => {
        const horizon = idx + 1
        const all = opportunities(horizon)
        const chosen = spaced(all, horizon)
        const gaps = chosen.map(row => row.excess)
        return [horizon, {
            count: chosen.length, averageExcess: gaps.length ? mean(gaps) : null,
            medianExcess: gaps.length ? median(gaps) : null,
            baselines: Array.from({ length: horizon }, (_, offset) => {
                const sample = all.filter((_, i) => i % horizon === offset).map(row => row.excess)
                return { offset, count: sample.length, averageExcess: sample.length ? mean(sample) : null }
            }),
            placeboPercentile: [5,20].includes(horizon) ?
                samplePercentile(mean(gaps), all, chosen.length, horizon, 10_000) : null,
        }]
    }))
    const cases = spaced(opportunities(hold).filter(row => atr.has(row.signal)), hold).map(row => {
        const window = rows.slice(row.i + 1, row.i + hold + 1).map(day => day.asset)
        const entry = window[0]
        const level = entry.open - multiplier * atr.get(row.signal)
        const hit = window.findIndex(day => day.low <= level || day.open <= level)
        const time = net(entry.open, window.at(-1).close)
        const gap = hit >= 0 && window[hit].open < level
        const stop = hit < 0 ? time : net(entry.open, (gap ? window[hit].open : level) * (1 - slippage))
        return { ...row, time, stop, level, gap, delta: stop - time,
            entry: entry.date, timeExit: window.at(-1).date, stopExit: hit < 0 ? null : window[hit].date,
            stoppedAt: hit < 0 ? null : hit + 1 }
    })
    const periods = ['2005–2013', '2014–2019', '2020–2023', '2024+']
    const byPeriod = periods.map((label, i) => {
        const bounds = [2005,2014,2020,2024,10000]
        return { label, ...stopMetrics(cases.filter(row => Number(row.signal.slice(0, 4)) >= bounds[i] &&
            Number(row.signal.slice(0, 4)) < bounds[i+1])) }
    })
    return { period: { from: rows[0]?.asset.date ?? null, through: rows.at(-1)?.asset.date ?? null, count: rows.length },
        hold, multiplier, fee, slippage, horizons, stop: stopMetrics(cases), byPeriod, cases }
}

// Whole-basket historical test with the same measure as the paper trials (proby.mjs):
// excess = net stock return - beta63 x net benchmark return, beta from the 63 daily log returns ending on the signal day.
const betaSessions = 63
const basketPeriods = [['2005–2013', 2005, 2014], ['2014–2019', 2014, 2020], ['2020–2023', 2020, 2024], ['2024+', 2024, 10000]]

const spread = xs => {
    if (xs.length < 2) return null
    const average = mean(xs)
    return Math.sqrt(xs.reduce((sum, value) => sum + (value - average) ** 2, 0) / (xs.length - 1))
}

function excessStats(values) {
    return values.length ? { count: values.length, mean: mean(values), median: median(values), sd: spread(values) } :
        { count: 0, mean: null, median: null, sd: null }
}

// Same arithmetic as relativeSnapshot(...).beta63 on rows[i - 63 .. i]; logs[j] is the return into rows[j + 1].
function betaAt(assetLogs, benchmarkLogs, i) {
    if (i < betaSessions) return null
    const a = assetLogs.slice(i - betaSessions, i)
    const b = benchmarkLogs.slice(i - betaSessions, i)
    const aMean = mean(a), bMean = mean(b)
    const cross = a.reduce((sum, x, k) => sum + (x - aMean) * (b[k] - bMean), 0)
    const base = b.reduce((sum, x) => sum + (x - bMean) ** 2, 0)
    return base > 0 ? cross / base : null
}

// Sum of `count` entries at least `spacing` sessions apart, drawn uniformly from consecutive opportunities.
function drawSum(random, values, count, spacing) {
    const slots = values.length - (count - 1) * (spacing - 1)
    if (count < 1 || slots < count) return null
    const chosen = new Set()
    for (let j = slots - count; j < slots; j++) {
        const candidate = Math.floor(random() * (j + 1))
        chosen.add(chosen.has(candidate) ? j : candidate)
    }
    let sum = 0
    let k = 0
    for (const slot of [...chosen].sort((a, b) => a - b)) sum += values[slot + k++ * (spacing - 1)]
    return sum
}

// Share of random draws whose mean is at or below the observed mean. groups: [{ values, count }].
function placeboRank(groups, observed, spacing, draws) {
    const total = groups.reduce((sum, group) => sum + group.count, 0)
    if (!total || !draws) return null
    const random = rng(147)
    let rank = 0
    for (let repetition = 0; repetition < draws; repetition++) {
        let sum = 0
        for (const group of groups) {
            if (!group.count) continue
            const part = drawSum(random, group.values, group.count, spacing)
            if (part === null) return null
            sum += part
        }
        if (sum / total <= observed) rank++
    }
    return rank / draws
}

const consecutive = list => list.every((row, k) => k === 0 || row.i === list[k - 1].i + 1)

function intraclass(cases) {
    const groups = new Map()
    for (const row of cases) groups.set(row.signal, [...(groups.get(row.signal) ?? []), row.excess])
    const n = cases.length
    const g = groups.size
    if (g < 2 || n <= g) return null
    const grand = mean(cases.map(row => row.excess))
    let between = 0, within = 0, squares = 0
    for (const values of groups.values()) {
        const m = mean(values)
        between += values.length * (m - grand) ** 2
        within += values.reduce((sum, value) => sum + (value - m) ** 2, 0)
        squares += values.length ** 2
    }
    const msb = between / (g - 1)
    const msw = within / (n - g)
    const k0 = (n - squares / n) / (g - 1)
    const denominator = msb + (k0 - 1) * msw
    return denominator > 0 ? (msb - msw) / denominator : null
}

function symbolCases(symbol, asset, benchmark, fee, hold, side, requireSector) {
    const rows = sharedDates(asset, benchmark)
    const log = key => rows.slice(1).map((row, i) => Math.log(row[key].close / rows[i][key].close))
    const assetLogs = log('asset'), benchmarkLogs = log('benchmark')
    const pool = []
    const cases = []
    let skipped = 0
    let firstFree = 1
    for (let i = 1; i + hold < rows.length; i++) {
        const row = rows[i], prior = rows[i - 1]
        // Entry at the next open (session 1), exit at the close of session `hold`.
        const entry = rows[i + 1], exit = rows[i + hold]
        const beta = betaAt(assetLogs, benchmarkLogs, i)
        const borrow = side === 'short' ? borrowFraction(entry.asset.date, exit.asset.date) : 0
        const assetNet = directionalReturn(side, entry.asset.open, exit.asset.close, fee, 0, borrow)
        const benchmarkNet = directionalReturn(side, entry.benchmark.open, exit.benchmark.close, fee, 0, borrow)
        const excess = beta === null ? null : assetNet - beta * benchmarkNet
        if (beta !== null) pool.push({ i, signal: row.asset.date, excess })
        const sectorChange = row.benchmark.close / prior.benchmark.close - 1
        if (breakoutSide(row.asset.close, prior.asset.high, prior.asset.low, sectorChange, requireSector) !== side || i < firstFree) continue
        // A signal on the exit day of the previous position is allowed; a position without beta still occupies its window.
        firstFree = i + hold
        if (beta === null) {
            skipped++
            continue
        }
        cases.push({ symbol, i, signal: row.asset.date, entry: entry.asset.date, exit: exit.asset.date,
            beta, assetNet, benchmarkNet, excess })
    }
    return { rows, pool, cases, skipped }
}

export function basketStudy(series, benchmark, fee, { hold = 5, placeboDraws = 10_000, bootstrapDraws = 4000, side = 'long', requireSector = true } = {}) {
    const spacing = hold
    const year = row => Number(row.signal.slice(0, 4))
    const periodOf = ([, from, to]) => row => year(row) >= from && year(row) < to
    const perSymbol = {}
    const prepared = Object.entries(series).map(([symbol, bars]) => {
        const work = symbolCases(symbol, bars, benchmark, fee, hold, side, requireSector)
        const values = work.cases.map(row => row.excess)
        const placebo = (poolRows, caseRows) => !caseRows.length ? null : consecutive(poolRows) ?
            placeboRank([{ values: poolRows.map(row => row.excess), count: caseRows.length }],
                mean(caseRows.map(row => row.excess)), spacing, placeboDraws) : null
        perSymbol[symbol] = {
            period: { from: work.rows[0]?.asset.date ?? null, through: work.rows.at(-1)?.asset.date ?? null, count: work.rows.length },
            signals: work.cases.length + work.skipped, skippedNoBeta: work.skipped,
            ...excessStats(values), placeboPercentile: placebo(work.pool, work.cases),
            byPeriod: basketPeriods.map(period => {
                const inPeriod = periodOf(period)
                const caseRows = work.cases.filter(inPeriod)
                return { label: period[0], ...excessStats(caseRows.map(row => row.excess)),
                    placeboPercentile: placebo(work.pool.filter(inPeriod), caseRows) }
            }),
        }
        return work
    })
    const cases = prepared.flatMap(work => work.cases).sort((a, b) => a.signal.localeCompare(b.signal) || a.symbol.localeCompare(b.symbol))
    const sessions = new Set(cases.map(row => row.signal)).size
    const values = cases.map(row => row.excess)
    const observed = values.length ? mean(values) : null
    const from = Object.values(perSymbol).map(row => row.period.from).filter(Boolean).sort()[0] ?? null
    const through = Object.values(perSymbol).map(row => row.period.through).filter(Boolean).sort().at(-1) ?? null
    const basket = {
        ...excessStats(values), sessions, signalsPerSession: sessions ? cases.length / sessions : null,
        skippedNoBeta: prepared.reduce((sum, work) => sum + work.skipped, 0),
        interval90: blockInterval(cases, 'excess', bootstrapDraws),
        // Every draw picks entries separately for each stock, then averages over all stocks together.
        placeboPercentile: observed === null || !prepared.every(work => consecutive(work.pool)) ? null :
            placeboRank(prepared.map(work => ({ values: work.pool.map(row => row.excess), count: work.cases.length })),
                observed, spacing, placeboDraws),
        clustering: { signalsPerSession: sessions ? cases.length / sessions : null, sessions, icc: intraclass(cases) },
        byPeriod: basketPeriods.map(period => ({ label: period[0], ...excessStats(cases.filter(periodOf(period)).map(row => row.excess)) })),
    }
    return {
        period: { from, through }, hold, fee, side, requireSector, borrowRate: side === 'short' ? borrowRate : 0, placeboDraws, bootstrapDraws,
        definition: 'Sesja sygnału: zamknięcie akcji ' + (side === 'short' ? 'poniżej minimum' : 'ponad maksimum') +
            ' poprzedniej sesji' + (requireSector ? (side === 'short' ? ' i spadek benchmarku' : ' i wzrost benchmarku') : '') +
            '. Wejście na otwarciu następnej sesji, wyjście na zamknięciu ' + hold +
            '. sesji (sesja wejścia liczy się jako pierwsza). Pozycje tej samej spółki nie nakładają się; sygnał w dniu wyjścia otwiera nową pozycję. Koszt ' + fee * 100 + '% z każdej strony.',
        measure: 'Nadwyżka = zwrot netto akcji − beta63 × zwrot netto SMH; beta63 to nachylenie OLS z 63 dziennych logarytmicznych stóp zwrotu kończących się w dniu sygnału. Okazje bez pełnych 63 stóp są pomijane i liczone w skippedNoBeta.',
        scope: 'Test warunku cenowego. Warunek fundamentalny, dywidendy i zmienne spready nie wchodzą do obliczeń. Okna bez pełnych ' + hold + ' sesji po sygnale są pominięte.',
        placebo: 'Placebo: ' + placeboDraws + ' losowań (ziarno 147) tylu samych wejść co reguła, w odstępach co najmniej ' + hold +
            ' sesji, spośród dni z dostępną betą. Percentyl to odsetek losowań ze średnią nadwyżki nie większą niż reguły.',
        symbols: perSymbol, basket, cases,
    }
}
