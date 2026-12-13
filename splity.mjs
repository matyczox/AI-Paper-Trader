const sandiskSplit = {
    date: '2026-11-20',
    factor: 8,
    source: 'https://www.sec.gov/Archives/edgar/data/2023554/000162828026075127/sndk-20261119.htm',
}

function closeTo(value, target) {
    return Number.isFinite(value) && Math.abs(Math.log(value / target)) < Math.log(1.15)
}

function validatePriceBasis(symbol, bars, splits, priorSeries, session) {
    if (symbol === 'SNDK' && session >= sandiskSplit.date && bars[0]?.date < sandiskSplit.date &&
        !splits.some(split => split.date === sandiskSplit.date && split.factor === sandiskSplit.factor)) {
        throw new Error('SNDK · źródło nie potwierdziło splitu 8:1 w notowaniach.')
    }

    const previous = new Map(priorSeries ?? [])
    const latestSplit = splits.at(-1)?.date
    for (let i = 1; i < bars.length; i++) {
        const bar = bars[i]
        const prior = bars[i - 1]
        const split = splitOn(splits, bar.date)
        if (split && closeTo(prior.close / bar.open, split.factor)) {
            throw new Error(symbol + ' · świece po obu stronach splitu mają różne podstawy.')
        }
    }

    const ratios = bars.slice(-12).flatMap(bar => previous.get(bar.date) > 0 ?
        [{ date: bar.date, ratio: previous.get(bar.date) / bar.close }] : [])
    const suspicious = ratios.filter(row => row.ratio >= 1.8 || row.ratio <= 1 / 1.8)
    if (!suspicious.length) return null
    const permitted = suspicious.every(({ date, ratio }) =>
        date < latestSplit && splits.some(split => split.date > date && closeTo(ratio, split.factor)))
    if (suspicious.length < 2 || !permitted || suspicious.length !== ratios.filter(row => row.date < latestSplit).length) {
        throw new Error(symbol + ' · niespójna zmiana podstawy zapisanej historii cen.')
    }
    return { status: 'potwierdzony_split', date: latestSplit, factor: splitOn(splits, latestSplit).factor,
        commonSessions: suspicious.length, source: symbol === 'SNDK' && latestSplit === sandiskSplit.date ? sandiskSplit.source : null }
}

function splitOn(splits, day) {
    return splits.find(split => split.date === day)
}

export { validatePriceBasis, sandiskSplit }
