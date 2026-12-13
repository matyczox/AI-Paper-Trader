import { companies, kospiSymbol } from './obserwacja.mjs'
import { nyDate, regularClose, regularOpen, seoulClose, seoulDate, seoulOpen } from './sesje.mjs'

const days = 30
const windows = [1, 3, 5]
const semiconductors = new Set(['MU', 'SNDK', 'NVDA', 'AMD', 'AVGO', 'INTC', 'MRVL'])
const infrastructure = new Set(['GEV', 'VRT'])
const filingLabels = {
    '2.02': 'Wyniki lub aktualizacja finansowa',
    '1.01': 'Istotna umowa',
    '2.01': 'Zakończenie przejęcia lub sprzedaży aktywów',
    '5.02': 'Zmiana w zarządzie',
}

function eventsFor(symbol, articles, filings, now) {
    const inWindow = date => typeof date === 'string' && /T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:\d{2})$/i.test(date) &&
        +now - Date.parse(date) >= 0 && +now - Date.parse(date) <= days * 86_400_000
    const releases = filings.flatMap(row => {
        const label = Object.entries(filingLabels).find(([item]) => row.items?.includes(item))?.[1]
        if (!/^8-K(?:\/A)?$/.test(row.form) || !label || !inWindow(row.acceptedAt)) return []
        return [{ type: 'SEC', title: label + ' (' + row.form + ')', url: row.url, at: row.acceptedAt }]
    })
    const mentions = articles.filter(row => row.directSymbols?.includes(symbol) && inWindow(row.publishedAt))
        .map(row => ({ type: 'nagłówek', title: row.title, url: row.url, at: row.publishedAt, publisher: row.publisher }))
    return [...releases, ...mentions].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
}

function reactionBenchmark(symbol) {
    if (companies[symbol]?.currency === 'KRW') return kospiSymbol
    if (semiconductors.has(symbol)) return 'SMH'
    return infrastructure.has(symbol) ? 'SPY' : 'QQQ'
}

function newsReactions(symbol, market, articles, filings, now) {
    const korean = companies[symbol]?.currency === 'KRW'
    const benchmark = reactionBenchmark(symbol)
    const output = { benchmark: benchmark === kospiSymbol ? 'KOSPI' : benchmark, windowDays: days,
        method: 'Zwrot cenowy względem wspólnej ceny bazowej. Różnica ze wskaźnikiem w punktach procentowych. Dla publikacji w trakcie sesji bazą jest zamknięcie tej sesji. Nagłówki mogą opisywać ruch, który już nastąpił.', events: [] }
    const asset = market[symbol]
    const index = market[benchmark]
    if (!asset?.bars?.length || !index?.bars?.length) return { ...output, status: 'brak wspólnych notowań' }
    const date = korean ? seoulDate : nyDate
    const open = korean ? seoulOpen : regularOpen
    const close = korean ? seoulClose : regularClose
    const calendar = korean ? index : market.SPY ?? index
    const sessionDays = (calendar.calendar ?? calendar.bars.map(bar => bar.date)).filter(day => open(day) <= +now)
    const stock = new Map(asset.bars.map(bar => [bar.date, bar]))
    const reference = new Map(index.bars.map(bar => [bar.date, bar]))
    const lastClosed = index.bars.at(-1).date
    const slots = new Set()

    for (const event of eventsFor(symbol, articles, filings, now)) {
        const published = new Date(event.at)
        const eventDay = date.format(published)
        const session = sessionDays.includes(eventDay)
        const timing = !session ? 'poza sesją' : +published < open(eventDay) ? 'przed otwarciem' :
            +published < close(eventDay) ? 'w trakcie sesji' : 'po zamknięciu'
        const anchor = sessionDays.findLast(day => timing === 'przed otwarciem' ? day < eventDay : day <= eventDay)
        const start = anchor ? sessionDays.indexOf(anchor) + 1 : -1
        const first = start >= 0 ? sessionDays[start] : null
        if (start < 0) continue

        // One observation per source type and first observable session. Multiple headlines can describe that same move.
        const key = event.type + '/' + (first ?? 'po-' + anchor)
        if (slots.has(key)) continue
        slots.add(key)
        const measure = (day, field) => {
            if (!day || close(anchor) > +now || (field === 'open' ? open(day) : close(day)) > +now) return null
            const a = stock.get(day)?.[field]
            const b = reference.get(day)?.[field]
            const startA = stock.get(anchor)?.close
            const startB = reference.get(anchor)?.close
            if (![a, b, startA, startB].every(value => Number.isFinite(value) && value > 0)) return null
            const stockReturn = a / startA - 1
            const benchmarkReturn = b / startB - 1
            return { day, stockReturn, benchmarkReturn, excess: stockReturn - benchmarkReturn }
        }
        const results = Object.fromEntries(windows.map(n => {
            const day = sessionDays[start + n - 1]
            return [n, measure(day, 'close')]
        }))
        const availability = Object.fromEntries(windows.map(n => {
            const day = sessionDays[start + n - 1]
            return [n, results[n] ? 'dostępne' : day && close(day) <= +now ? 'brak zgodnych świec' : 'czeka na zamknięcie']
        }))
        output.events.push({ ...event, timing, anchorDate: anchor, firstSession: first ?? null,
            status: results[1] ? 'rozliczony pierwszy odczyt' : first && first <= lastClosed ? 'brak zgodnych świec' : 'czeka na zamknięcie',
            gap: measure(first, 'open'), returns: results, availability })
    }
    return { ...output, priceSource: asset.source, benchmarkSource: index.source,
        priceArchive: asset.archive, benchmarkArchive: index.archive, events: [
        ...output.events.filter(item => item.type === 'SEC').slice(0, 4),
        ...output.events.filter(item => item.type === 'nagłówek').slice(0, 6),
    ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)) }
}

export { newsReactions, reactionBenchmark }
