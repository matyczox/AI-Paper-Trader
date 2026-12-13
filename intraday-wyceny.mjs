const dayMs = 86_400_000
const maxBaselineGap = 4 * dayMs
const horizons = [7, 30, 60, 90]
const recentRevisionWindow = 7 * dayMs
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const marketDates = {
    US: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', dateStyle: 'short' }),
    KR: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', dateStyle: 'short' }),
}

const iso = value => new Date(value).toISOString()
const finite = value => Number.isFinite(value) ? value : null
const currency = value => typeof value === 'string' && /^[A-Z]{3}$/.test(value) ? value : null
const text = value => typeof value === 'string' && value.trim() ? value.trim() : null
const list = value => Array.isArray(value) ? value : []
const rounded = value => Number.isFinite(value) ? Number(value.toPrecision(12)) : null

function dateOnly(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
    const parsed = Date.parse(value)
    return Number.isFinite(parsed) && iso(parsed).slice(0, 10) === value ? value : null
}

function timestamp(value) {
    if (value instanceof Date) return finite(+value)
    // The numeric contract is milliseconds. Unix seconds must not turn into a 1970 observation.
    if (typeof value === 'number' && value >= 100_000_000_000) return finite(+new Date(value))
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
        !dateOnly(value.slice(0, 10))) return null
    return finite(Date.parse(value))
}

function marketDay(symbol, time) {
    return marketDates[symbol.endsWith('.KS') ? 'KR' : 'US'].format(time)
}

function monthNumber(value) {
    return Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7))
}

function normalizePeriod(raw, snapshot) {
    const period = text(raw?.period)
    const annualLabel = period?.match(/^(Current|Next) Year \((\d{4})\)$/i)
    const quarterLabel = period?.match(/^(?:Current|Next) Qtr\. \(([A-Za-z]+) (\d{4})\)$/i)
    const annual = raw?.annual ?? Boolean(annualLabel)
    if (typeof annual !== 'boolean' || (annualLabel && !annual) || (quarterLabel && annual)) return null
    const endDate = dateOnly(raw?.endDate)
    if (raw?.endDate != null && !endDate) return null
    const explicitMonth = dateOnly(typeof raw?.endMonth === 'string' ? raw.endMonth + '-01' : null)?.slice(0, 7)
    if (raw?.endMonth != null && !explicitMonth) return null
    if (endDate && explicitMonth && !endDate.startsWith(explicitMonth)) return null
    const quarterMonth = months.indexOf(quarterLabel?.[1].slice(0, 3).toLowerCase()) + 1
    const labelMonth = quarterMonth ? quarterLabel[2] + '-' + String(quarterMonth).padStart(2, '0') : null
    const endMonth = endDate?.slice(0, 7) ?? explicitMonth ?? labelMonth
    const fiscalYear = annualLabel?.[2] ?? endMonth?.slice(0, 4)
    const id = annual ? fiscalYear && 'FY:' + fiscalYear : endMonth && 'Q:' + endMonth
    if (!id) return null
    const role = annualLabel?.[1].toLowerCase() === 'current' ? 'fy1' : annualLabel ? 'fy2' : null
    const revenue = finite(raw?.revenueAvg)
    return {
        id, period: period ?? id, annual, role: role ?? (annual && ['fy1', 'fy2'].includes(raw.fiscalRole) ? raw.fiscalRole : null),
        endDate, endMonth, eps: finite(raw?.current), epsCurrency: snapshot.currency,
        revenue: revenue >= 0 ? revenue : null, revenueCurrency: currency(raw?.revenueCurrency),
        analysts: finite(raw?.analysts), epsLow: finite(raw?.low), epsHigh: finite(raw?.high),
        basis: text(raw?.basis) ?? snapshot.basis, history: raw?.history ?? {},
        historyBasis: raw?.historyBasis ?? snapshot.historyBasis,
    }
}

function normalizeConsensus(raw, symbol, cutoff) {
    if (raw?.symbol !== symbol) return null
    const time = timestamp(raw.observedAt)
    if (time === null || time > cutoff) return null
    const snapshot = {
        time, observedAt: iso(time), source: text(raw.source), currency: currency(raw.currency),
        mode: text(raw.mode), basis: text(raw.basis), basisWarning: text(raw.basisWarning),
        historyBasis: raw.historyBasis,
    }
    const periods = list(raw.periods).map(period => normalizePeriod(period, snapshot)).filter(Boolean)
    return periods.length ? { ...snapshot, periods } : null
}

function normalizePrice(raw, symbol, cutoff) {
    const time = timestamp(raw?.at)
    const observed = timestamp(raw?.observedAt)
    if (!(Number.isFinite(raw?.price) && raw.price > 0) || time === null || time > cutoff ||
        (raw.symbol != null && raw.symbol !== symbol) ||
        (raw.observedAt != null && (observed === null || observed < time || observed > cutoff))) return null
    return {
        time, at: iso(time), price: raw.price, observedAt: observed === null ? null : iso(observed),
        currency: currency(raw.currency), basis: text(raw.basis), source: text(raw.source), kind: text(raw.kind),
    }
}

function normalizeSplits(splits, cutoff) {
    return list(splits).flatMap(raw => {
        const at = timestamp(raw?.at)
        const date = dateOnly(raw?.date)
        if ((!date && at === null) || (raw.at != null && (at === null || at > cutoff))) return []
        return [{ at, date }]
    })
}

function sameShares(left, right, splits, symbol) {
    if (left.basis && right.basis) return left.basis === right.basis
    if (!splits.length) return true
    const [start, end] = [Math.min(left.time, right.time), Math.max(left.time, right.time)]
    const firstDay = marketDay(symbol, start)
    const lastDay = marketDay(symbol, end)
    return !splits.some(({ at, date }) => at !== null ? start < at && at <= end : firstDay <= date && date <= lastDay)
}

function samePeriod(left, right) {
    if (left.annual !== right.annual) return false
    if (left.endDate && right.endDate) return left.endDate === right.endDate
    if (left.endMonth && right.endMonth) return left.endMonth === right.endMonth
    return left.id === right.id
}

function singlePeriod(periods, wanted) {
    const matching = periods.filter(wanted)
    return matching.length === 1 ? matching[0] : null
}

function priceAt(prices, target) {
    return prices.find(price => price.time <= target) ?? null
}

function priceForObservation(prices, target) {
    const quote = priceAt(prices, target)
    return quote && target - quote.time <= maxBaselineGap ? quote : null
}

function rangeChange(from, to, { eps = false } = {}) {
    return {
        from, to, change: rounded(to - from),
        pct: from > 0 && (!eps || to > 0) ? rounded((to / from - 1) * 100) : null,
    }
}

function status(code, extra = {}) {
    return { status: code, ...extra }
}

function observedPrice(price) {
    if (!price) return null
    const { time, ...observed } = price
    return observed
}

function priceChange(quote, baseline, target, splits, symbol) {
    if (!quote) return status('price-missing')
    if (!baseline || baseline.time > quote.time) return status('price-history-missing')
    const evidence = { at: baseline.at, observedAt: baseline.observedAt, source: baseline.source }
    if (target - baseline.time > maxBaselineGap) return status('price-history-gap', evidence)
    if (!quote.currency || !baseline.currency) return status('currency-missing', evidence)
    if (quote.currency !== baseline.currency) return status('currency-mismatch', evidence)
    if (!sameShares(quote, baseline, splits, symbol)) return status('share-basis-mismatch', evidence)
    if (baseline.time === quote.time) return status('no-new-market-price', evidence)
    return status('ok', { ...evidence, ...rangeChange(baseline.price, quote.price) })
}

function priceBetween(prices, fromTime, toTime, splits, symbol) {
    const end = priceForObservation(prices, toTime)
    return { ...priceChange(end, priceAt(prices, fromTime), fromTime, splits, symbol), endAt: end?.at ?? null }
}

function archiveChange(field, snapshot, period, baseline, previous, splits, symbol) {
    if (!baseline) return status('estimate-history-missing')
    const evidence = { at: baseline.observedAt, source: baseline.source }
    if (!previous) return status('period-history-missing', evidence)
    if (!snapshot.source || !baseline.source) return status('estimate-source-missing', evidence)
    if (snapshot.source !== baseline.source) return status('estimate-source-mismatch', evidence)
    if (period[field] === null || previous[field] === null) return status(field + '-missing', evidence)
    const currencyKey = field === 'eps' ? 'epsCurrency' : 'revenueCurrency'
    if (!period[currencyKey] || !previous[currencyKey]) return status('currency-missing', evidence)
    if (period[currencyKey] !== previous[currencyKey]) return status('currency-mismatch', evidence)
    if (field === 'eps') {
        if (snapshot.mode !== baseline.mode) {
            return status('eps-mode-mismatch', evidence)
        }
        const verifiedInterval = period.basis && period.basis === previous.basis &&
            sameShares({ time: snapshot.time }, { time: baseline.time }, splits, symbol)
        if (((snapshot.basisWarning || baseline.basisWarning) && !verifiedInterval) ||
            !sameShares({ time: snapshot.time, basis: period.basis }, { time: baseline.time, basis: previous.basis }, splits, symbol)) {
            return status('share-basis-mismatch', evidence)
        }
    }
    return status('ok', { ...evidence, ...rangeChange(previous[field], period[field], { eps: field === 'eps' }) })
}

function windowRevision(field, current, period, archives, target, splits, symbol) {
    const beforeTarget = archives.filter(snapshot => snapshot.time <= target)
    const matching = beforeTarget.flatMap(snapshot => {
        const previous = singlePeriod(snapshot.periods, candidate => samePeriod(period, candidate))
        return previous ? [{ snapshot, previous }] : []
    })
    const changes = matching.filter(({ snapshot }) => target - snapshot.time <= maxBaselineGap)
        .map(({ snapshot, previous }) => archiveChange(field, current, period, snapshot, previous, splits, symbol))
    if (changes.length) return changes.find(change => change.status === 'ok') ?? changes[0]
    const baseline = matching[0]?.snapshot ?? beforeTarget[0]
    if (baseline && target - baseline.time > maxBaselineGap) {
        return status('estimate-history-gap', { at: baseline.observedAt, source: baseline.source })
    }
    return archiveChange(field, current, period, baseline, null, splits, symbol)
}

function latestRevision(field, current, period, recent, prices, splits, symbol) {
    let newer = current, newerPeriod = period
    for (const older of recent) {
        const olderPeriod = singlePeriod(older.periods, candidate => samePeriod(period, candidate))
        const change = archiveChange(field, newer, newerPeriod, older, olderPeriod, splits, symbol)
        if (change.status !== 'ok') continue
        if (change.change !== 0 && change.change !== null) {
            return { ...change, toAt: newer.observedAt, price: priceBetween(prices, older.time, newer.time, splits, symbol) }
        }
        newer = older
        newerPeriod = olderPeriod
    }
    return null
}

function providerChange(snapshot, period, days, splits, symbol) {
    const target = snapshot.time - days * dayMs
    const evidence = { targetAt: iso(target), observedAt: snapshot.observedAt, source: snapshot.source }
    const previous = finite(period.history[days])
    if (period.eps === null || previous === null) return status('provider-eps-history-missing', evidence)
    if (!period.epsCurrency) return status('currency-missing', evidence)
    const basis = text(period.historyBasis?.[days]) ?? text(period.historyBasis)
    if (snapshot.basisWarning ||
        !sameShares({ time: snapshot.time, basis: period.basis }, { time: target, basis }, splits, symbol)) {
        return status('share-basis-mismatch', evidence)
    }
    return status('ok', { ...evidence, ...rangeChange(previous, period.eps, { eps: true }) })
}

function forwardPE(quote, snapshot, periods, splits, symbol) {
    const evidence = {
        value: null, eps: periods.every(period => period.eps !== null) ? rounded(periods.reduce((sum, period) => sum + period.eps, 0)) : null,
        periods: periods.map(period => period.id), estimateAt: snapshot.observedAt, source: snapshot.source,
    }
    if (!quote) return status('price-missing', evidence)
    if (evidence.eps === null) return status('eps-missing', evidence)
    if (evidence.eps <= 0) return status('eps-nonpositive', evidence)
    if (!quote.currency || periods.some(period => !period.epsCurrency)) return status('currency-missing', evidence)
    if (periods.some(period => quote.currency !== period.epsCurrency)) return status('currency-mismatch', evidence)
    const verifiedBasis = quote.basis && periods.every(period => period.basis === quote.basis)
    if ((snapshot.basisWarning && !verifiedBasis) ||
        periods.some(period => !sameShares(quote, { time: snapshot.time, basis: period.basis }, splits, symbol))) {
        return status('share-basis-mismatch', evidence)
    }
    const value = rounded(quote.price / periods.reduce((sum, period) => sum + period.eps, 0))
    return value === null ? status('ratio-out-of-range', evidence) : status('ok', { ...evidence, value })
}

function nextQuarters(snapshot, symbol, cutoff) {
    const today = marketDay(symbol, cutoff)
    const month = monthNumber(today)
    const quarters = snapshot.periods.filter(period => {
        if (period.annual) return false
        if (period.endDate) return period.endDate > today
        return monthNumber(period.endMonth) > month
    }).sort((a, b) => a.endMonth.localeCompare(b.endMonth))
    const next = quarters.slice(0, 4)
    if (next.length < 4) return null
    if (quarters[4]?.endMonth === next[3].endMonth) return null
    const first = next[0]
    if (first.endDate ? Date.parse(first.endDate) - Date.parse(today) > 105 * dayMs : monthNumber(first.endMonth) > month + 3) return null
    for (let index = 1; index < next.length; index++) {
        const prior = next[index - 1]
        const period = next[index]
        if (prior.endDate && period.endDate) {
            const elapsed = Date.parse(period.endDate) - Date.parse(prior.endDate)
            if (elapsed < 77 * dayMs || elapsed > 105 * dayMs) return null
        } else if (monthNumber(period.endMonth) - monthNumber(prior.endMonth) !== 3) return null
    }
    // A month-only period ending this month can still be the first unexpired quarter.
    if (snapshot.periods.some(period => !period.annual && !period.endDate && period.endMonth === today.slice(0, 7))) return null
    return next
}

function snapshotEvidence(snapshot, cutoff) {
    if (!snapshot) return null
    return {
        observedAt: snapshot.observedAt, source: snapshot.source, currency: snapshot.currency, mode: snapshot.mode,
        basisWarning: snapshot.basisWarning, stale: cutoff - snapshot.time > 7 * dayMs,
    }
}

function recentComparisons(snapshot, period, archives, prices, splits, symbol) {
    const comparisons = []
    const endPrice = priceForObservation(prices, snapshot.time)
    for (const baseline of archives) {
        const previous = singlePeriod(baseline.periods, candidate => samePeriod(period, candidate))
        if (!previous) continue
        const eps = archiveChange('eps', snapshot, period, baseline, previous, splits, symbol)
        const revenue = archiveChange('revenue', snapshot, period, baseline, previous, splits, symbol)
        const startPrice = priceAt(prices, baseline.time)
        const price = priceChange(endPrice, startPrice, baseline.time, splits, symbol)
        // Retain dated observations even when the per-share or currency basis prevents a comparison.
        comparisons.push({
            at: baseline.observedAt, source: baseline.source, eps, revenue, price,
            priceAt: endPrice?.at ?? null, epsValue: previous.eps, epsCurrency: previous.epsCurrency,
            revenueValue: previous.revenue, revenueCurrency: previous.revenueCurrency,
        })
    }
    return comparisons
}

function periodEvidence(period) {
    const { history, historyBasis, basis, ...evidence } = period
    return evidence
}

/**
 * Calculate from raw point-in-time observations. Prices use the moment a close was observable.
 * History contains estimates actually collected at observedAt. The retrospective EPS trend is reported separately.
 */
export function calculateValuation({ symbol, asOf, quote, consensus, ntmConsensus, history, prices, splits } = {}) {
    const cutoff = timestamp(asOf)
    if (!text(symbol) || cutoff === null) throw new TypeError('Wycena wymaga symbolu oraz poprawnego czasu odcięcia.')
    const splitEvents = normalizeSplits(splits, cutoff)
    const suppliedQuote = normalizePrice(quote, symbol, cutoff)
    const points = [suppliedQuote, ...list(prices).map(price => normalizePrice(price, symbol, cutoff))].filter(Boolean)
        .sort((a, b) => b.time - a.time)
    const currentQuote = suppliedQuote ?? points[0] ?? null
    const rawSnapshots = [consensus, ...list(history)]
    const snapshots = rawSnapshots.map(raw => normalizeConsensus(raw, symbol, cutoff)).filter(Boolean).sort((a, b) => b.time - a.time)
    const current = snapshots[0]
    const archives = snapshots.filter((snapshot, index) => snapshot.time < current.time &&
        snapshot.time >= cutoff - 90 * dayMs - maxBaselineGap && snapshots[index - 1]?.time !== snapshot.time)
    const ntmCandidates = [normalizeConsensus(ntmConsensus, symbol, cutoff), current].filter(Boolean)
        .sort((a, b) => b.time - a.time).flatMap(snapshot => {
            const quarters = nextQuarters(snapshot, symbol, cutoff)
            if (!quarters) return []
            return [{ ...forwardPE(currentQuote, snapshot, quarters, splitEvents, symbol),
                stale: snapshotEvidence(snapshot, cutoff).stale, mode: snapshot.mode }]
        })
    const ntm = ntmCandidates.find(candidate => candidate.status === 'ok') ?? ntmCandidates[0]
    const quoteStale = currentQuote ? cutoff - currentQuote.time > 5 * dayMs : false
    const estimateEvidence = snapshotEvidence(current, cutoff)
    const valuation = {
        symbol, asOf: iso(cutoff),
        status: !current || !currentQuote ? 'partial' : quoteStale || estimateEvidence.stale ? 'stale' : 'ok',
        quote: currentQuote && { ...observedPrice(currentQuote), stale: quoteStale },
        consensus: estimateEvidence,
        forwardPE: {
            fy1: status('fiscal-period-missing', { value: null }),
            fy2: status('fiscal-period-missing', { value: null }),
            ntm: ntm ?? status('four-future-quarters-missing', { value: null }),
        },
        priceWindows: {},
        archivePriceWindows: {},
        providerPrice: null,
        periods: [],
        observations: [],
    }
    const windows = horizons.map(days => {
        const target = cutoff - days * dayMs
        const price = priceChange(currentQuote, priceAt(points, target), target, splitEvents, symbol)
        valuation.priceWindows[days] = { targetAt: iso(target), ...price }
        return { days, target, price }
    })
    if (!current) return valuation

    for (const role of ['fy1', 'fy2']) {
        const period = singlePeriod(current.periods, candidate => candidate.role === role)
        if (period) valuation.forwardPE[role] = forwardPE(currentQuote, current, [period], splitEvents, symbol)
    }

    const dated = new Map()
    const providerQuote = priceForObservation(points, current.time)
    valuation.providerPrice = observedPrice(providerQuote)
    for (const window of windows) {
        const providerTarget = current.time - window.days * dayMs
        window.providerPrice = priceChange(providerQuote, priceAt(points, providerTarget), providerTarget, splitEvents, symbol)
    }
    const recent = archives.filter(snapshot => snapshot.time >= cutoff - recentRevisionWindow)
    valuation.periods = current.periods.map(period => {
        const observations = recentComparisons(current, period, archives, points, splitEvents, symbol)
        for (const row of observations) {
            if (!dated.has(row.at)) dated.set(row.at, { at: row.at, source: row.source,
                quote: observedPrice(priceForObservation(points, Date.parse(row.at))), periods: [] })
            dated.get(row.at).periods.push({ id: period.id, eps: row.epsValue, epsCurrency: row.epsCurrency,
                revenue: row.revenueValue, revenueCurrency: row.revenueCurrency })
        }
        const firstComparable = Object.fromEntries(['eps', 'revenue'].flatMap(field => {
            const row = observations.findLast(candidate => candidate[field].status === 'ok')
            return row ? [[field, { ...row[field], price: row.price, priceAt: row.priceAt }]] : []
        }))
        const revisions = Object.fromEntries(windows.map(({ days, target, price, providerPrice }) => [days, {
            targetAt: iso(target),
            eps: windowRevision('eps', current, period, archives, target, splitEvents, symbol),
            revenue: windowRevision('revenue', current, period, archives, target, splitEvents, symbol),
            price, providerPrice, providerEps: providerChange(current, period, days, splitEvents, symbol),
        }]))
        for (const row of Object.values(revisions)) {
            for (const change of [row.eps, row.revenue]) {
                if (change.status === 'ok' && !valuation.archivePriceWindows[change.at]) {
                    valuation.archivePriceWindows[change.at] = priceBetween(points, Date.parse(change.at), current.time, splitEvents, symbol)
                }
            }
        }
        const lastRevision = Object.fromEntries(['eps', 'revenue'].flatMap(field => {
            const change = latestRevision(field, current, period, recent, points, splitEvents, symbol)
            return change ? [[field, change]] : []
        }))
        return { ...periodEvidence(period), revisions, firstComparable, lastRevision }
    })
    const observations = [...dated.values()].sort((a, b) => a.at.localeCompare(b.at))
    valuation.observations = observations.length > 8 ? [observations[0], ...observations.slice(-7)] : observations
    return valuation
}

function compactChange(field) {
    return field.pct === null ? { change: field.change } : { pct: field.pct }
}

function compactWindow(field) {
    if (field.status !== 'ok') return field.status
    return { at: field.at, ...compactChange(field) }
}

/** Keep PE and same-period revisions readable when all companies are in one model packet. */
export function valuationForModel(full) {
    const { consensus, quote, forwardPE, priceWindows, periods } = full
    const compact = {
        status: full.status, price: quote?.price ?? null, priceAt: quote?.at ?? null, currency: quote?.currency ?? null,
        estimateAt: consensus?.observedAt ?? null, epsMode: consensus?.mode ?? null,
        ...(quote?.stale ? { priceStale: true } : {}),
        ...(consensus?.stale ? { estimateStale: true } : {}),
        ...(consensus?.basisWarning ? { basisWarning: consensus.basisWarning } : {}),
        priceWindows: Object.fromEntries(horizons.map(days => [days, compactWindow(priceWindows[days])])),
    }
    const providerWindows = {}
    const archivePrices = [], priceIndexes = new Map()
    function priceIndex(change, row) {
        if (change.status !== 'ok') return null
        const price = full.archivePriceWindows[change.at]
        const identical = price.endAt === quote?.at && price.status === row.price.status && price.at === row.price.at
        if (identical && Date.parse(row.targetAt) - Date.parse(change.at) < dayMs) return null
        if (!priceIndexes.has(change.at)) {
            priceIndexes.set(change.at, archivePrices.length)
            archivePrices.push({ at: price.at ?? null, ...(price.status === 'ok' ? compactChange(price) : { status: price.status }) })
        }
        return priceIndexes.get(change.at)
    }
    for (const role of ['fy1', 'fy2']) {
        const pe = forwardPE[role]
        const period = singlePeriod(periods, candidate => candidate.role === role)
        const firstObserved = Object.fromEntries(Object.entries(period?.firstComparable ?? {}).flatMap(([field, change]) => {
            const alreadyShown = horizons.some(days => period.revisions[days][field].status === 'ok' && period.revisions[days][field].at === change.at)
            return alreadyShown ? [] : [[field, { ...compactWindow(change), priceAt: change.priceAt, price: compactWindow(change.price) }]]
        }))
        const lastRevision = Object.fromEntries(Object.entries(period?.lastRevision ?? {}).map(([field, change]) => [field, {
            fromAt: change.at, toAt: change.toAt, from: change.from, to: change.to, ...compactChange(change),
            price: { fromAt: change.price.at ?? null, toAt: change.price.endAt,
                ...(change.price.status === 'ok' ? compactChange(change.price) : { status: change.price.status }) },
        }]))
        compact[role] = period ? {
            period: period.period, eps: period.eps, ...(period.epsCurrency !== quote?.currency ? { epsCurrency: period.epsCurrency } : {}),
            revenue: period.revenue, ...(period.revenueCurrency !== quote?.currency ? { revenueCurrency: period.revenueCurrency } : {}), pe: pe.value,
            ...(pe.status !== 'ok' ? { peStatus: pe.status } : {}),
            revisions: Object.fromEntries(horizons.map(days => {
                const row = period.revisions[days]
                const provider = row.providerEps.status === 'ok'
                if (provider) providerWindows[days] = compactWindow(row.providerPrice)
                const archiveAt = row.eps.status === 'ok' ? row.eps.at : row.revenue.status === 'ok' ? row.revenue.at : null
                const epsPriceIndex = priceIndex(row.eps, row)
                const revenuePriceIndex = row.revenue.at === row.eps.at && row.eps.status === 'ok' ? epsPriceIndex : priceIndex(row.revenue, row)
                const commonPriceIndex = row.eps.at === archiveAt && row.eps.status === 'ok' ? epsPriceIndex : revenuePriceIndex
                return [days, {
                    ...(archiveAt ? { at: archiveAt } : {}),
                    ...(commonPriceIndex !== null ? { priceIndex: commonPriceIndex } : {}),
                    eps: row.eps.status === 'ok' ? compactChange(row.eps) : row.eps.status,
                    revenue: row.revenue.status === 'ok' ? { ...compactChange(row.revenue),
                        ...(row.revenue.at !== archiveAt ? { at: row.revenue.at, priceIndex: revenuePriceIndex } : {}) } : row.revenue.status,
                    ...(provider ? { providerEps: compactChange(row.providerEps) } : {}),
                }]
            })),
            ...(Object.keys(firstObserved).length ? { firstObserved } : {}),
            ...(Object.keys(lastRevision).length ? { lastRevision } : {}),
        } : { pe: null, peStatus: pe.status }
    }
    if (archivePrices.length) {
        compact.archivePriceAt = full.providerPrice?.at ?? null
        compact.archivePrices = archivePrices
    }
    if (Object.keys(providerWindows).length) {
        compact.providerPriceAt = full.providerPrice?.at ?? null
        compact.providerPriceWindows = providerWindows
    }
    const ntm = forwardPE.ntm
    compact.ntm = ntm.status === 'ok' ? {
        pe: ntm.value, eps: ntm.eps, periods: ntm.periods, estimateAt: ntm.estimateAt, mode: ntm.mode, source: ntm.source,
        ...(ntm.stale ? { stale: true } : {}),
    } : { pe: null, peStatus: ntm.status }
    return compact
}
