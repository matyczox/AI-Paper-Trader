import { existsSync, readdirSync } from 'node:fs'
import { commitAnalysis, cost, download, indicators, json, marketData, path, sessionCutoff, stocks, tickers, volatility, observedStocks, researchSymbols, locked, save, readStopStudies } from './papier.mjs'
import { news, marketNews } from './odczyt.mjs'
import { watchX } from './x.mjs'
import { optionSummary } from './opcje.mjs'
import { stockPerps, watchHyperliquid } from './hiper.mjs'
import { watchSubstack } from './substack.mjs'
import { breakoutTest, stopStudy, extendedTechnicals, relativeSnapshot, basketStudy } from './badanie.mjs'
import { cik, filings, fundamentals, predictionMarkets, videos, videoInfo, estimates } from './zrodla.mjs'
import { trialSymbols } from './proby.mjs'
import { breakoutSide } from './kierunek.mjs'
import { logEvent, errorText } from './zdarzenia.mjs'
import { companies, kospiSymbol } from './obserwacja.mjs'
import { newsReactions } from './reakcje-news.mjs'
import { ownershipEvidence, exchangeActivity } from './kapital.mjs'

// Historical basket tests use the paper-trial universe.
const basket = trialSymbols

const macroSymbols = ['RSP', 'HYG', 'IEF', '^TNX']
const polishTime = new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', dateStyle: 'short', timeStyle: 'short' })
const amount = value => Number.isFinite(value) ? value.toFixed(2) : '—'
const pct = value => Number.isFinite(value) ? (value * 100).toFixed(1) + '%' : '—'
const billions = value => Number.isFinite(value) ? (value / 1e9).toFixed(2) + ' mld USD' : '—'
const dateFmt = date => date ? polishTime.format(new Date(date)) : 'brak daty'

const trendforce = 'https://www.trendforce.com/presscenter/news/20261119-13314.html'
const hbm = 'https://s25.q4cdn.com/621799436/files/doc_financials/2026/q4/Q4-26-Earnings-Deck.pdf#page=13'
const muResult = 'https://investors.micron.com/news/press-release/2026/Micron-Technology-Inc--Reports-Record-Fiscal-Fourth-Quarter-and-Full-Year-2026-Results/'
const muCalendar = 'https://investors.micron.com/news/press-release/2026/Micron-Technology-to-Report-Fiscal-First-Quarter-Results-on-December-17-2026/default.aspx'
const neb = 'https://assets.nebius.com/assets/5bc733ff-bed7-415c-af10-74ce7881a764/Nebius-SHL-2026-Q3.pdf'
const sandisk = 'https://investor.sandisk.com/news-releases/news-release-details/sandisk-reports-fiscal-first-quarter-2027-financial-results'
const fed = 'https://www.federalreserve.gov/newsevents/2026-December.htm'
export const upcoming = [
    { date: '2026-12-09', symbol: 'Rynek', kind: 'macro', status: 'kalendarz Fed', text: 'Decyzja FOMC i projekcje', url: fed },
    { date: '2026-12-17', symbol: 'MU', kind: 'earnings', status: 'emitent potwierdził', announcedDate: '2026-11-19', timing: 'konferencja 16:30 ET', text: 'Wyniki Q1 FY2027 i nowy guidance', url: muCalendar },
]
const watch = {
    MU: [
        { date: '2026-09-30', text: 'Większość wolumenu HBM na 2027 zakontraktowana. Obserwuj ceny i wolumen po 2027.', url: hbm },
        { date: '2026-09-30', text: 'Guidance Q1 FY27: przychody 61,5 ±1,5 mld USD, skorygowana marża brutto ok. 86,25%, EPS 38,15 ±1,00 USD.', url: muResult },
        { date: '2026-11-19', text: 'TrendForce spodziewa się spadku cen kontraktowych NAND o 0–5% k/k w Q1 2027.', url: trendforce },
        { date: '2026-07-09', text: 'Micron zapowiedział ponad 250 mld USD inwestycji w USA do 2035 r. W Idaho pierwsze wafle z dwóch fabryk planuje na połowę 2027 i koniec 2028.', url: 'https://investors.micron.com/news/press-release/2026/Micron-Accelerates-U-S--Investments-Pours-First-Concrete-at-New-York-Fab/default.aspx' },
    ],
    SNDK: [
        { date: '2026-11-19', text: 'TrendForce prognozuje nadpodaż NAND i spadek cen o 0–5% k/k w Q1 2027. Obserwuj realizowane ceny i zapasy.', url: trendforce },
        { date: '2026-10-29', text: 'Wyniki i guidance Sandiska. Kwoty na akcję w komunikacie są sprzed splitu 8:1.', url: sandisk },
    ],
    NBIS: [
        { date: '2026-11-12', text: 'Zarząd zakłada na 2027 przychody 12–13 mld USD, capex 40–45 mld USD i wyjście na zero przed podatkiem w Q4. Obserwuj finansowanie i terminy rozruchu.', url: neb },
    ],
}

const price = record => record?.intraday?.price ?? record?.bars.at(-1)?.close

function thesis(symbol, record) {
    const lastPrice = price(record)
    const valuation = symbol === 'MU' && Number.isFinite(lastPrice) ? {
        price: lastPrice, priceDate: record.intraday?.at ?? record.bars.at(-1).date,
        assumptions: [
            { name: 'słabszy', eps: 60, multiple: 6 },
            { name: 'środkowy', eps: 100, multiple: 8 },
            { name: 'mocniejszy', eps: 140, multiple: 9 },
        ].map(a => ({ ...a, impliedPrice: a.eps * a.multiple, difference: a.eps * a.multiple / lastPrice - 1 })),
        reverse: [6, 8, 10].map(multiple => ({ multiple, impliedEps: lastPrice / multiple })),
        interpretation: 'Robocze scenariusze zysku na akcję po normalizacji cyklu. Mnożniki i EPS są założeniami.',
    } : null
    return { symbol, datedEvidence: watch[symbol] ?? [], valuation }
}

function regime(data, vix3m) {
    const vix = data.VIX?.series.at(-1)
    const longer = vix3m?.series.at(-1)
    const tnx = data['^TNX']
    const latestYield = tnx?.bars.at(-1)
    const kospi = data[kospiSymbol]
    const breadth = stocks.filter(symbol => data[symbol]?.bars.at(-1)?.date === data.SPY?.bars.at(-1)?.date && data[symbol])
        .map(symbol => indicators(data[symbol].bars))
        .filter(metrics => Number.isFinite(metrics.sma50))
    return {
        vix: vix ? { date: vix[0], value: vix[1], source: data.VIX.source } : null,
        vix3m: longer ? { date: longer[0], value: longer[1], source: vix3m.source } : null,
        vixFrontMinus3m: vix && longer && vix[0] === longer[0] ? vix[1] - longer[1] : null,
        vxn: data.VXN?.series.at(-1) ?? null,
        fear: data['Fear & Greed'] ? { ...data['Fear & Greed'], series: undefined } : null,
        tnx: latestYield ? { date: latestYield.date, value: latestYield.close, current: tnx.intraday, source: tnx.source } : null,
        kospi: kospi ? { ...indicators(kospi.bars), source: kospi.source } : null,
        rspSpy: data.RSP && data.SPY ? relativeSnapshot(data.RSP.bars, data.SPY.bars) : null,
        hygIef: data.HYG && data.IEF ? relativeSnapshot(data.HYG.bars, data.IEF.bars) : null,
        breadth: { above50: breadth.filter(metrics => metrics.close > metrics.sma50).length, count: breadth.length },
    }
}

async function gather(entries) {
    const keys = Object.keys(entries)
    const settled = await Promise.allSettled(Object.values(entries).map(load => load()))
    const data = {}, errors = {}
    settled.forEach((row, i) => {
        const key = keys[i]
        if (row.status !== 'fulfilled') logEvent('blad', { where: 'edge:' + key, message: errorText(row.reason) })
        if (row.status === 'fulfilled') data[key] = row.value
        else errors[key] = row.reason?.stderr?.match(/returned error: (\d{3})/)?.[1] ?
            'HTTP ' + row.reason.stderr.match(/returned error: (\d{3})/)[1] :
            row.reason?.code ? 'Źródło chwilowo niedostępne' : row.reason?.message
    })
    return { data, errors }
}

function batch(symbols, fn) {
    return gather(Object.fromEntries(symbols.map(symbol => [symbol, () => fn(symbol)])))
}

// Runs at most `limit` tasks at once; the rest wait their turn.
function limited(limit) {
    let active = 0
    const waiting = []
    const next = () => {
        if (active >= limit || !waiting.length) return
        active++
        waiting.shift()()
    }
    return task => new Promise((resolve, reject) => {
        waiting.push(() => task().then(resolve, reject).finally(() => {
            active--
            next()
        }))
        next()
    })
}

export function fedQuery(now) {
    return now.toISOString().slice(0,10) <= '2026-12-09' ?
        'Fed rate decision in December' : 'Fed interest rate decision'
}

function recentArchivedNews(symbols, now) {
    const groups = new Map(symbols.map(symbol => [symbol, new Map()]))
    const day = new Date(+now - 30 * 86_400_000).toISOString().slice(0, 10)
    const folder = path('archiwum-analiz')
    const snapshots = existsSync(folder) ? readdirSync(folder).filter(name =>
        /^\d{4}-\d{2}-\d{2}T.*\.json$/.test(name) && name.slice(0, 10) >= day).sort().reverse() : []
    let snapshotDay
    let visitedSymbols = new Set()
    for (const name of snapshots) {
        const date = name.slice(0, 10)
        if (date !== snapshotDay) {
            snapshotDay = date
            visitedSymbols = new Set()
        }
        if (visitedSymbols.size === groups.size) continue
        try {
            const saved = json(path('archiwum-analiz/' + name))
            if (!(Date.parse(saved.availableAt ?? saved.at) <= +now)) continue
            for (const [symbol, group] of groups) {
                const items = saved.news?.groups?.[symbol]?.items
                if (visitedSymbols.has(symbol) || !Array.isArray(items)) continue
                visitedSymbols.add(symbol)
                for (const article of items) {
                    if (article.url && !group.has(article.url)) group.set(article.url, article)
                }
            }
        } catch (error) {
            logEvent('blad', { where: 'archiwum-news', message: errorText(error) })
        }
    }
    return groups
}

function analysisPrices(quotes, now) {
    const folder = path('archiwum-swiec')
    if (!existsSync(folder)) return quotes
    for (const name of readdirSync(folder).filter(name => /^\d{4}-\d{2}-\d{2}\.json$/.test(name)).sort().reverse()) {
        try {
            const archive = json(path('archiwum-swiec/' + name))
            if (!(Date.parse(archive.fetchedAt) <= +now) || !archive.bars) continue
            return Object.fromEntries(Object.entries(quotes).map(([symbol, quote]) => {
                const saved = archive.bars[symbol]
                if (!saved?.length || !quote.bars?.length || quote.splits?.some(row => row.date > archive.cutoff)) {
                    return [symbol, quote]
                }
                const current = new Map(quote.bars.map(row => [row.date, row]))
                const common = saved.filter(row => current.has(row.date)).slice(-3)
                const sameBasis = common.length >= 2 && common.every(row => ['open', 'high', 'low', 'close'].every(field =>
                    Math.abs(row[field] / current.get(row.date)[field] - 1) < 0.00001))
                if (!sameBasis) return [symbol, quote]
                const missing = saved.filter(row => row.date <= archive.cutoff && !current.has(row.date) &&
                    ['open', 'high', 'low', 'close'].every(field => Number.isFinite(row[field]) && row[field] > 0))
                if (!missing.length) return [symbol, quote]
                return [symbol, { ...quote, bars: [...quote.bars, ...missing].sort((a, b) => a.date.localeCompare(b.date)),
                    calendar: [...new Set([...quote.calendar, ...missing.map(row => row.date)])].sort(),
                    archive: { file: 'archiwum-swiec/' + name, dates: missing.map(row => row.date), fetchedAt: archive.fetchedAt } }]
            }))
        } catch (error) {
            logEvent('blad', { where: 'archiwum-swiec:analiza', message: errorText(error) })
        }
    }
    return quotes
}

async function report(symbols, now, withLeverageSample = false) {
    const cutoff = sessionCutoff(now)
    const policyQuery = fedQuery(now)
    const covered = symbols.filter(symbol => cik[symbol])
    const noCik = Object.fromEntries(symbols.filter(symbol => !cik[symbol] && companies[symbol]?.currency !== 'KRW').map(symbol =>
        [symbol, 'Brak CIK w tabeli zrodla.mjs, pominięto dane SEC']))
    // SEC allows only a few simultaneous requests; both SEC batches share one queue.
    const sec = limited(3)
    const yahoo = limited(4)
    const nasdaq = limited(6)
    const result = await gather({
        market: () => marketData([...tickers, ...macroSymbols, ...symbols], now, true),
        'VIX3M': () => volatility('VIX3M', cutoff),
        filings: () => batch(covered, symbol => sec(() => filings(symbol, now, 10))),
        fundamentals: () => batch(covered, symbol => sec(() => fundamentals(symbol, now))),
        estimates: () => batch(symbols, symbol => yahoo(() => estimates(symbol, now))),
        news: () => news(symbols, 12, now),
        marketNews: () => marketNews(now),
        social: () => watchX(now),
        substack: () => watchSubstack(now, 3),
        hyperliquid: () => watchHyperliquid(),
        perps: () => stockPerps(symbols, withLeverageSample),
        activity: () => batch(covered, symbol => exchangeActivity(symbol, now, url => nasdaq(() => download(url, { timeout: 6 })))),
        videos: () => batch(symbols.includes('MU') ? ['PARADYGMAT','MU','NVDA'] : symbols.includes('SNDK') ? ['PARADYGMAT','NVDA'] : ['NVDA'], key => videos(key, now, 3)),
        prediction: () => batch(symbols.includes('MU') ? [policyQuery, 'Micron earnings'] : [policyQuery],
            query => predictionMarkets(query, now)),
    })
    const loaded = result.data
    const ownership = await batch(covered, symbol => ownershipEvidence(symbol,
        loaded.filings?.data[symbol]?.ownership, url => sec(() =>
            download(url, { agent: 'AI-Paper-Trader/1.0 (local market research)', timeout: 8 }))))
    const quotes = loaded.market?.data ?? {}
    const archivedNews = recentArchivedNews(symbols, now)
    const contextQuotes = analysisPrices(quotes, now)
    const signalErrors = {}
    const research = Object.fromEntries(symbols.map(symbol => {
        const quote = quotes[symbol]
        const contextQuote = contextQuotes[symbol]
        const company = companies[symbol]
        const watchOnly = Boolean(company && !basket.includes(symbol))
        const benchmarks = company?.currency === 'KRW' ? { KOSPI: contextQuotes[kospiSymbol] } :
            Object.fromEntries(['SPY','QQQ','SMH'].map(key => [key, contextQuotes[key]]))
        const tech = contextQuote ? extendedTechnicals(contextQuote.bars, benchmarks) : null
        const daily = contextQuote ? indicators(contextQuote.bars) : null
        // The paper rule is evaluated only on one common completed session.
        const simple = quote ? indicators(quote.bars) : null
        const smh = quotes.SMH ? indicators(quotes.SMH.bars) : null
        const signalReady = Boolean(!watchOnly && simple && smh && simple.date === smh.date)
        if (!watchOnly && !signalReady) signalErrors[symbol] = !simple ? 'Brak notowań spółki, nie oceniono reguły cenowej' :
            !smh ? 'Brak notowań SMH, nie oceniono reguły cenowej' :
                'Ostatnie zamknięcia spółki (' + simple.date + ') i SMH (' + smh.date + ') mają różne daty, nie oceniono reguły cenowej'
        const companyFilings = loaded.filings?.data[symbol] ?? null
        const articles = archivedNews.get(symbol)
        for (const article of loaded.news?.groups[symbol]?.items ?? []) articles.set(article.url, article)
        return [symbol, { ...thesis(symbol, contextQuote), technicals: tech, daily, dailyArchive: contextQuote?.archive,
            name: company?.name, issuer: company?.issuer, watchOnly,
            signals: signalReady ? { date: simple.date, price: simple.close, priorHigh: simple.previousHigh, priorLow: simple.previousLow,
                direction: breakoutSide(simple.close, simple.previousHigh, simple.previousLow, smh.day),
                abovePriorHigh: simple.close > simple.previousHigh, sectorDaily: smh.day, sectorHigher: smh.day > 0,
                nextSessionReference: simple.high, fundamentalCheck: 'Do potwierdzenia w raporcie emitenta i danych branżowych.' } : null,
            filings: companyFilings, newsReactions: newsReactions(symbol, contextQuotes, [...articles.values()], companyFilings?.rows ?? [], now),
            fundamentals: loaded.fundamentals?.data[symbol] ?? null,
            capital: { ownership: ownership.data[symbol] ?? null, leverage: loaded.fundamentals?.data[symbol]?.leverage ?? null,
                perp: loaded.perps?.items[symbol] ?? null, exchange: loaded.activity?.data[symbol] ?? null },
            estimates: loaded.estimates?.data[symbol] ?? null,
        }]
    }))
    const investigation = symbols.includes('MU') && quotes.MU && quotes.SMH ?
        breakoutTest(quotes.MU.bars, quotes.SMH.bars, cost) : null
    const summary = { at: now.toISOString(), availableAt: new Date().toISOString(), cutoff, symbols, regime: regime(quotes, loaded.VIX3M), research,
        calendar: upcoming.filter(item => item.date >= now.toISOString().slice(0,10) &&
            (item.symbol === 'Rynek' || symbols.includes(item.symbol))),
        news: loaded.news ?? null, social: loaded.social ?? null, hyperliquid: loaded.hyperliquid ?? null, videos: loaded.videos?.data ?? {},
        marketNews: loaded.marketNews ?? null, substack: loaded.substack ?? null,
        perps: loaded.perps ?? null,
        prediction: Object.values(loaded.prediction?.data ?? {}),
        study: investigation, errors: { ...result.errors, market: loaded.market?.errors ?? {},
            filings: { ...noCik, ...loaded.filings?.errors }, fundamentals: { ...noCik, ...loaded.fundamentals?.errors },
            signals: signalErrors,
            ownership: ownership.errors,
            activity: loaded.activity?.errors ?? {},
            estimates: loaded.estimates?.errors ?? {},
            videos: loaded.videos?.errors ?? {}, prediction: loaded.prediction?.errors ?? {},
            news: loaded.news?.errors ?? {}, social: loaded.social?.errors ?? {},
            marketNews: loaded.marketNews?.errors ?? result.errors.marketNews ?? {},
            substack: loaded.substack?.errors ?? result.errors.substack ?? {} },
    }
    return { summary, market: quotes }
}

function printPrediction(feed, max = 12) {
    console.log('\nPolymarket · ' + feed.query + ' · ' + dateFmt(feed.observedAt))
    if (!feed.events.length) console.log('Brak pasujących aktywnych kontraktów w odczycie.')
    for (const event of feed.events.slice(0, max === 12 ? 3 : 1)) {
        console.log(event.title + ' · ' + event.source)
        for (const contract of [...event.contracts].sort((a,b) => Number(b.usable)-Number(a.usable) || b.implied-a.implied).slice(0,max)) {
            console.log('  ' + pct(contract.implied) + '  ' + contract.question)
            console.log('  spread ' + (Number.isFinite(contract.spread) ? (contract.spread * 100).toFixed(1) + ' p.p.' : '—') + ' · płynność ' + amount(contract.liquidity) +
                ' USD · ' + (contract.flags.length ? contract.flags.join(', ') : 'pełny odczyt'))
        }
    }
}

function printStudy(result) {
    console.log(result.definition)
    console.log(result.scope)
    for (const [horizon, { signal, unconditional }] of Object.entries(result.study)) {
        console.log(horizon + ' sesji · n=' + signal.count + ' · mediana ' + pct(signal.median) +
            ' · mediana różnicy wobec SMH ' + (Number.isFinite(signal.medianExcess) ?
                (signal.medianExcess * 100).toFixed(1) + ' p.p.' : '—') + ' · próba bazowa n=' + unconditional.count +
            ', mediana ' + pct(unconditional.median))
    }
}

function printEdge(report) {
    console.log('Przegląd analityczny · ' + dateFmt(report.at))
    const market = report.regime
    console.log('VIX ' + amount(market.vix?.value) + ' · VIX 3M ' + amount(market.vix3m?.value) +
        ' · 10Y ' + amount(market.tnx?.value) + '% · Fear & Greed ' + (market.fear?.value ?? '—'))
    console.log('RSP/SPY za 20 sesji ' + pct(market.rspSpy?.relative[20]) + ' · HYG/IEF ' +
        pct(market.hygIef?.relative[20]) + ' · nad SMA50 ' + market.breadth.above50 + '/' + market.breadth.count)
    if (market.kospi) console.log('KOSPI ' + amount(market.kospi.close) + ' pkt · ' + market.kospi.date +
        ' · 1 sesja ' + pct(market.kospi.day) + ' · 20 sesji ' + pct(market.kospi.month))
    const printed = new Set()
    for (const [topic, group] of Object.entries(report.marketNews?.groups ?? {})) {
        const article = group.items.find(item => !printed.has(item.id))
        if (!article) continue
        printed.add(article.id)
        console.log(topic + ' · ' + dateFmt(article.publishedAt) + ' · ' + article.title + ' · ' + article.url)
    }
    for (const row of Object.values(report.research)) {
        const benchmark = companies[row.symbol]?.currency === 'KRW' ? 'KOSPI' : 'SMH'
        console.log('\n' + (row.name ? row.name + ' · ' : '') + row.symbol + ' · siła wobec ' + benchmark + ' za 20 sesji ' +
            pct(row.technicals?.relatives[benchmark]?.relative[20]) + ' · ATR14 ' + pct(row.technicals?.atrPct))
        if (row.issuer) console.log('  Relacje inwestorskie · ' + row.issuer)
        if (row.signals) console.log('Wybicie po zamknięciu ' + row.signals.date + ' · ' +
            (row.signals.direction?.toUpperCase() ?? 'brak') + ' · wcześniejsze minimum ' + amount(row.signals.priorLow) +
            ' · maksimum ' + amount(row.signals.priorHigh) + ' USD · SMH ' + pct(row.signals.sectorDaily))
        if (row.fundamentals?.annual) console.log('Rok do ' + row.fundamentals.annual.end + ' · przychody ' +
            billions(row.fundamentals.annual.values.revenue.value) + ' · FCF ' + billions(row.fundamentals.annual.fcf))
        const capital = row.capital
        if (capital.leverage) console.log('  Dług ujawniony ' + billions(capital.leverage.reportedDebt) + ' · zadłużenie netto ' +
            billions(capital.leverage.netDebt) + ' · dług/kapitał własny ' + pct(capital.leverage.debtToEquity) +
            ' · bilans na ' + capital.leverage.periodEnd)
        if (capital.perp) console.log('  ' + capital.perp.contract + ' · maks. ' + amount(capital.perp.maxLeverage) +
            '× · open interest ' + amount(capital.perp.openInterest) + ' · funding ' + capital.perp.funding)
        if (capital.perp?.leverageSample) printLeverageSample(row.symbol, capital.perp.leverageSample)
        for (const row of [...(capital.ownership?.insiders ?? []), ...(capital.ownership?.largeHolders ?? [])].slice(0, 2)) {
            console.log('  ' + row.form + ' · ' + dateFmt(row.acceptedAt) + ' · ' + row.status + ' · ' + row.url)
        }
        if (row.estimates?.basisWarning) console.log('  '+row.estimates.basisWarning)
        for (const estimate of row.estimates?.periods.filter(period => period.annual) ?? []) {
            const currency = row.estimates.currency
            console.log('  ' + estimate.period + ' · ' + row.estimates.mode + ' ' + amount(estimate.current) +
                ' ' + currency + (row.estimates.basisWarning ? '' : ' · 30 dni temu ' + amount(estimate.history[30]) + ' ' + currency) +
                ' · ' + row.estimates.source)
        }
        for (const item of row.datedEvidence) console.log('  ' + item.date + ' · ' + item.text + ' ' + item.url)
        for (const article of report.news?.groups[row.symbol]?.items.slice(0, 2) ?? []) console.log('  ' +
            dateFmt(article.publishedAt) + ' · ' + article.title + ' · ' + article.url)
        for (const event of row.newsReactions.events.filter(event => event.type === 'SEC').slice(0, 2)) {
            const first = event.returns[1]
            console.log('  Reakcja po ' + event.title + ' z ' + dateFmt(event.at) + ' · ' +
                (first ? first.day + ' · ' + pct(first.stockReturn) + ' · ' + amount(first.excess * 100) +
                    ' p.p. względem ' + row.newsReactions.benchmark : event.status))
        }
        for (const filing of row.filings?.rows.slice(0, 2) ?? []) {
            console.log('  ' + filing.filingDate + ' · SEC ' + filing.form + ' · ' + filing.url)
        }
        if (row.valuation) console.log('Scenariusze USD · ' + row.valuation.assumptions.map(a =>
            a.name + ' ' + a.impliedPrice).join(' · '))
    }
    for (const item of report.calendar) console.log(item.date + ' · ' + item.text + ' · ' + item.url)
    for (const group of Object.values(report.videos)) {
        for (const item of group.items.slice(0, 2)) console.log(group.channel + ' · ' + item.title + ' · ' + item.url)
    }
    for (const account of report.social?.accounts ?? []) {
        for (const post of account.posts.slice(0, 2)) {
            const stamp = post.publishedAt ? dateFmt(post.publishedAt) : post.publishedDate ?? 'brak daty'
            const preview = post.text.split(/\s+/).filter(Boolean).slice(0, 14).join(' ')
            console.log('@' + account.handle + ' · ' + stamp + ' · ' + (preview || 'wpis z załącznikiem') + ' · ' + post.url)
            if (post.optionObservation) console.log('  ' + optionSummary(post.optionObservation))
        }
    }
    for (const target of report.hyperliquid?.accounts ?? []) {
        console.log('Hyperliquid · ' + target.label + ' · ' + (target.address ?
            target.positions.length + ' pozycji w zwróconych danych · ' + target.fills.length + ' ostatnich wykonań' :
            'oczekuje na publiczny adres 0x'))
    }
    if (report.hyperliquid?.error) console.log('Hyperliquid · ' + report.hyperliquid.error)
    for (const market of report.prediction) printPrediction(market, 3)
    if (report.study) printStudy(report.study)
    const issues = Object.entries(report.errors).flatMap(([name, value]) =>
        typeof value === 'object' ? Object.entries(value).map(([key, problem]) => name + ' ' + key + ' · ' + problem) :
            [name + ' · ' + value])
    for (const issue of issues) console.log(issue)
}

const pct2 = value => Number.isFinite(value) ? (value * 100).toFixed(2) + '%' : '—'
const place = value => Number.isFinite(value) ? (value * 100).toFixed(1) + ' pc.' : '—'

function printBasket(result) {
    console.log(result.definition)
    console.log(result.measure)
    console.log(result.period.from + ' – ' + result.period.through + ' · SMH jako benchmark')
    const line = (label, row) => label.padEnd(10) + String(row.count).padStart(5) + ' okazji · średnia ' + pct2(row.mean) +
        ' · mediana ' + pct2(row.median) + ' · odch. std. ' + pct2(row.sd) + ' · placebo ' + place(row.placeboPercentile)
    for (const [symbol, row] of Object.entries(result.symbols)) {
        console.log('\n' + symbol + ' · ' + row.period.from + ' – ' + row.period.through + ' · sygnałów ' + row.signals +
            ' (bez bety ' + row.skippedNoBeta + ')')
        console.log('  ' + line('całość', row))
        for (const part of row.byPeriod) console.log('  ' + line(part.label, part))
    }
    const total = result.basket
    console.log('\nKoszyk · ' + total.count + ' okazji w ' + total.sessions + ' sesjach sygnału · pominięto bez bety ' + total.skippedNoBeta)
    console.log('  średnia nadwyżka ' + pct2(total.mean) + ' · mediana ' + pct2(total.median) + ' · odch. std. ' + pct2(total.sd) +
        ' · przedział 90% ' + (total.interval90?.map(pct2).join(' do ') ?? 'brak') + ' · placebo łączne ' + place(total.placeboPercentile))
    console.log('  skupienie: ' + (total.clustering.signalsPerSession ?? NaN).toFixed(2) + ' sygnału na sesję · ICC ' +
        (Number.isFinite(total.clustering.icc) ? total.clustering.icc.toFixed(3) : '—'))
    for (const part of total.byPeriod) console.log('  ' + part.label.padEnd(10) + String(part.count).padStart(5) + ' okazji · średnia ' + pct2(part.mean))
}

function printLeverageSample(symbol, sample) {
    if (!sample) {
        console.log(symbol + ' · brak kontraktu na Hyperliquid XYZ')
        return
    }
    console.log(symbol + ' · próba portfeli Hyperliquid XYZ · sprawdzono ' + sample.addressesChecked + '/' + sample.addressesSampled +
        ' · otwarte pozycje ' + sample.openPositions + ' · dźwignia >1× ' + sample.withLeverage + '/' + sample.knownLeverage +
        ' ze znaną dźwignią · long ' + sample.bySide.LONG.leveraged + ' · short ' + sample.bySide.SHORT.leveraged)
}

export async function researchCommand(args) {
    const [command, ...arguments_] = args
    const outputJson = arguments_.includes('--json')
    const tokens = arguments_.filter(token => token !== '--json')
    const now = new Date()
    let result
    switch (command) {
        case 'edge': {
            const persist = tokens.includes('--zapisz')
            const withLeverageSample = tokens.includes('--dzwignia')
            const symbols = [...new Set(tokens.filter(token => !['--zapisz', '--dzwignia'].includes(token)).map(token => token.toUpperCase()))]
            if (symbols.length > observedStocks.length || symbols.some(symbol => !/^[A-Z0-9][A-Z0-9.-]{0,12}$/.test(symbol))) {
                throw new Error('Podaj do ' + observedStocks.length + ' symboli, np. edge MU 005930.KS. Bez argumentów: obserwowane spółki.')
            }
            if (withLeverageSample && (!symbols.length || symbols.length > 3)) {
                throw new Error('Z --dzwignia podaj od jednego do trzech symboli, np. edge MU NVDA --dzwignia.')
            }
            const { summary, market } = await report(symbols.length ? symbols : observedStocks, now, withLeverageSample)
            result = summary
            if (persist) {
                if (!Object.values(result.research).some(row => row.technicals)) {
                    throw new Error('Brak notowań do zapisania raportu edge.')
                }
                await commitAnalysis(result, market)
            }
            if (!outputJson) printEdge(result)
            break
        }
        case 'dzwignia': {
            const symbols = [...new Set(tokens.map(token => token.toUpperCase()))]
            if (!symbols.length || symbols.length > 3 || symbols.some(symbol => !observedStocks.includes(symbol))) {
                throw new Error('Podaj od jednego do trzech obserwowanych symboli, np. papier dzwignia MU NVDA.')
            }
            result = await stockPerps(symbols, true)
            if (!outputJson) for (const symbol of symbols) printLeverageSample(symbol, result.items[symbol]?.leverageSample)
            break
        }
        case 'polymarket':
            result = await predictionMarkets(tokens.join(' ') || fedQuery(now), now)
            if (!outputJson) printPrediction(result)
            break
        case 'material':
            if (tokens.length !== 1) throw new Error('Składnia: material <adres filmu lub ID>')
            result = await videoInfo(tokens[0])
            if (!outputJson) {
                console.log(result.title + ' · ' + (result.channel ?? 'kanał niedostępny'))
                console.log((result.publishedAt ?? 'data niedostępna') + ' · ' + result.source)
                if (result.descriptionExcerpt) console.log(result.descriptionExcerpt)
                if (result.captionLanguages.length) console.log('Języki napisów · ' + result.captionLanguages.join(', '))
            }
            break
        case 'wideo':
            if (tokens.length > 1) throw new Error('Składnia: wideo MU | NVDA | <ID kanału>')
            result = await videos(tokens[0] ?? 'MU', now)
            if (!outputJson) for (const row of result.items) console.log((row.publishedAt ?? 'data niedostępna') +
                ' · ' + row.title + ' · ' + row.url)
            break
        case 'fundamenty':
        case 'filingi': {
            const symbols = [...new Set((tokens.length ? tokens : researchSymbols).map(token => token.toUpperCase()))]
            if (symbols.length > 5) throw new Error('Podaj do pięciu symboli.')
            const load = command === 'fundamenty' ? fundamentals : filings
            result = await batch(symbols, symbol => load(symbol, now))
            if (!Object.keys(result.data).length) process.exitCode = 1
            if (!outputJson) console.log(JSON.stringify(result, null, 2))
            break
        }
        case 'test-stop': {
            const persist = tokens.includes('--zapisz')
            const parameters = tokens.filter(token => token !== '--zapisz')
            if (parameters.length > 2 || parameters.some(symbol => !/^[A-Za-z0-9][A-Za-z0-9.-]{0,12}$/.test(symbol))) {
                throw new Error('Składnia: papier test-stop [MU SOXX] [--zapisz] [--json]')
            }
            const [symbol = 'MU', benchmark = 'SOXX'] = parameters.map(token => token.toUpperCase())
            if (symbol === benchmark) throw new Error('Podaj różne instrumenty.')
            const { data, errors } = await marketData([symbol, benchmark], now, false, { from: '2005-01-01' })
            if (!data[symbol] || !data[benchmark]) throw new Error(Object.values(errors).join(' · '))
            result = { at: now.toISOString(), symbol, benchmark, ...stopStudy(data[symbol].bars, data[benchmark].bars, cost) }
            if (persist) await locked(() => {
                const studies = readStopStudies()
                studies[symbol + '/' + benchmark] = result
                save('test-stop.json', JSON.stringify(studies, null, 2) + '\n')
            })
            if (!outputJson) {
                const s = result.stop
                console.log(symbol + '/' + benchmark + ' · ' + result.period.from + ' – ' + result.period.through + ' · ' + s.count + ' okazji')
                if (s.count) {
                    console.log('Stop uruchomiony ' + s.activated + ' razy (' + pct(s.activationRate) + ') · luki ' + s.gaps)
                    console.log('Średni zwrot: czas ' + pct(s.timeMean) + ' · stop ' + pct(s.stopMean) +
                        ' · różnica ' + pct(s.meanDelta) + ' · 90% przedział ' + (s.meanDelta90?.map(pct).join(' do ') ?? 'brak'))
                    console.log('Najgorsze 10%: czas ' + pct(s.timeWorst10) + ' · stop ' + pct(s.stopWorst10) +
                        ' · względna poprawa ' + pct(s.tailImprovement))
                }
            }
            break
        }
        case 'test-kierunki':
        case 'test-koszyk': {
            const persist = tokens.includes('--zapisz')
            if (tokens.some(token => token !== '--zapisz')) throw new Error('Składnia: papier ' + command + ' [--zapisz] [--json]')
            const { data, errors } = await marketData([...basket, 'SMH'], now, false, { from: '2005-01-01' })
            const missing = [...basket, 'SMH'].filter(symbol => !data[symbol])
            if (missing.length) throw new Error('Brak notowań: ' + missing.map(symbol => symbol + ' (' + (errors[symbol] ?? 'brak') + ')').join(' · '))
            const resultFor = study => ({ at: now.toISOString(), benchmark: 'SMH', ...study })
            const bars = Object.fromEntries(basket.map(symbol => [symbol, data[symbol].bars]))
            const studyFor = options => {
                const { cases, ...study } = basketStudy(bars, data.SMH.bars, cost, options)
                return study
            }
            if (command === 'test-kierunki') {
                const studies = ['long', 'short'].flatMap(side => [true, false].map(requireSector => studyFor({ side, requireSector })))
                result = { at: now.toISOString(), benchmark: 'SMH', studies }
                if (persist) await locked(() => save('test-kierunki.json', JSON.stringify(result, null, 2) + '\n'))
                if (!outputJson) for (const study of studies) {
                    console.log('\n' + study.side.toUpperCase() + ' · ' + (study.requireSector ? 'z potwierdzeniem SMH' : 'bez warunku kierunku SMH'))
                    printBasket(resultFor(study))
                }
            } else {
                result = resultFor(studyFor())
                if (persist) await locked(() => save('test-koszyk.json', JSON.stringify(result, null, 2) + '\n'))
                if (!outputJson) printBasket(result)
            }
            break
        }
        case 'test': {
            if (tokens.length > 1 || (tokens[0] && !/^[A-Za-z0-9][A-Za-z0-9.-]{0,12}$/.test(tokens[0]))) {
                throw new Error('Składnia: test MU')
            }
            const symbol = tokens[0]?.toUpperCase() ?? 'MU'
            const { data, errors } = await marketData([symbol, 'SMH'], now)
            if (!data[symbol] || !data.SMH) throw new Error(Object.values(errors).join(' · '))
            result = { symbol, ...breakoutTest(data[symbol].bars, data.SMH.bars, cost) }
            if (!outputJson) printStudy(result)
            break
        }
    }
    if (outputJson) console.log(JSON.stringify(result, null, 2))
}
