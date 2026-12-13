import { download } from './papier.mjs'
import { nyDate } from './sesje.mjs'
import { sandiskSplit } from './splity.mjs'
import { companies } from './obserwacja.mjs'
import { balanceLeverage, ownershipIndex } from './kapital.mjs'

export const cik = Object.freeze({
    MU: '0000723125', SNDK: '0002023554', NBIS: '0001513845', NVDA: '0001045810',
    AMD: '0000002488', AVGO: '0001730168', MRVL: '0001835632', INTC: '0000050863',
    META: '0001326801', MSFT: '0000789019', GEV: '0001996810', VRT: '0001674101',
    GOOGL: '0001652044',
})

const assetChannels = Object.freeze({
    PARADYGMAT: { name: 'Paradygmat', id: 'UCzhHyWK-xb2xiyvfMnuXoDw' },
    MU: { name: 'Micron Technology', id: 'UCBqcI352Dc2ExKq1uSdwZvg' },
    NVDA: { name: 'NVIDIA', id: 'UCHuiy8bXnmK5nisYHUd1J5g' },
})
const secIdentity = 'AI-Paper-Trader/1.0 (local market research)'
const dateOnly = /^\d{4}-\d{2}-\d{2}$/
const samePeriodForms = /^(10-K|20-F|40-F)(\/A)?$/
const validSlug = /^[a-z0-9][a-z0-9-]+$/i
const mediaId = /^[A-Za-z0-9_-]{11}$/

function secUrl(id, accession, document = '') {
    const plain = accession.replaceAll('-', '')
    return 'https://www.sec.gov/Archives/edgar/data/' + Number(id) + '/' + plain + '/' +
        (document ? encodeURIComponent(document) : accession + '-index.htm')
}

async function secJson(url) {
    return JSON.parse(await download(url, { agent: secIdentity, maxBuffer: 14_000_000 }))
}

export async function filings(symbol, now, limit = 4) {
    const id = cik[symbol]
    if (!id) throw new Error('Brak dopasowanego CIK dla ' + symbol)
    const source = 'https://data.sec.gov/submissions/CIK' + id + '.json'
    const data = await secJson(source)
    const recent = data.filings.recent
    if (data.cik && Number(data.cik) !== Number(id)) throw new Error('SEC zwrócił ten sam adres dla innej spółki')
    const rows = recent.form.flatMap((form, i) => {
        const accepted = recent.acceptanceDateTime[i]
        const filingDate = recent.filingDate[i]
        const items = recent.items?.[i]?.split(',').map(item => item.trim()).filter(Boolean) ?? []
        if (!/^(10-K|10-Q|8-K|6-K|20-F|40-F)(\/A)?$/.test(form) ||
            !dateOnly.test(filingDate) || filingDate > now.toISOString().slice(0,10) ||
            (accepted && +new Date(accepted) > +now)) return []
        const accession = recent.accessionNumber[i]
        return [{ form, filingDate, acceptedAt: accepted || null, items, accession,
            url: secUrl(id, accession), label: recent.primaryDocDescription?.[i] || null }]
    }).slice(0, limit)
    return { company: data.name, symbol, source, rows, ownership: ownershipIndex(id, recent, now, secUrl) }
}

const tags = {
    revenue: ['RevenueFromContractWithCustomerExcludingAssessedTax', 'SalesRevenueNet', 'Revenues', 'RevenueFromContractWithCustomerIncludingAssessedTax'],
    income: ['NetIncomeLoss', 'ProfitLoss'],
    cfo: ['NetCashProvidedByUsedInOperatingActivities'],
    capex: ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets'],
    cash: ['CashAndCashEquivalentsAtCarryingValue'],
    inventory: ['InventoryNet'],
    eps: ['EarningsPerShareDiluted'],
}

function secFact(facts, label, asOf, period) {
    const instantaneous = label === 'cash' || label === 'inventory'
    const unit = label === 'eps' ? 'USD/shares' : 'USD'
    const candidates = tags[label].flatMap(tag => (facts[tag]?.units[unit] ?? []).map(row => ({ ...row, tag })))
        .filter(row => samePeriodForms.test(row.form) && row.filed <= asOf && row.end <= asOf && Number.isFinite(row.val)
            && (period ? row.end === period.end && (instantaneous ? !row.start : row.start === period.start) :
                row.start && (+new Date(row.end) - +new Date(row.start)) / 86_400_000 >= 335 &&
                (+new Date(row.end) - +new Date(row.start)) / 86_400_000 <= 395))
        .sort((a,b) => b.end.localeCompare(a.end) || b.filed.localeCompare(a.filed) ||
            (a.tag === b.tag ? 0 : tags[label].indexOf(a.tag) - tags[label].indexOf(b.tag)))
    return candidates[0] ?? null
}

export async function fundamentals(symbol, now) {
    const id = cik[symbol]
    if (!id) throw new Error('Brak dopasowanego CIK dla ' + symbol)
    const source = 'https://data.sec.gov/api/xbrl/companyfacts/CIK' + id + '.json'
    const data = await secJson(source)
    if (data.cik && Number(data.cik) !== Number(id)) throw new Error('SEC zwrócił dane innej spółki')
    const facts = data.facts['us-gaap'] ?? {}
    const date = now.toISOString().slice(0,10)
    const leverage = balanceLeverage(data.facts, date, accession => secUrl(id, accession))
    const revenue = secFact(facts, 'revenue', date)
    if (!revenue) return { symbol, source, company: data.entityName, annual: null, leverage,
        status: 'Brak porównywalnego rocznego przychodu w US GAAP, w USD.' }
    const values = Object.fromEntries(Object.keys(tags).map(label => {
        const row = label === 'revenue' ? revenue : secFact(facts, label, date, revenue)
        return [label, row ? { value: row.val, filed: row.filed, tag: row.tag, url: secUrl(id, row.accn) } : null]
    }))
    const fcf = values.cfo && values.capex ? values.cfo.value - Math.abs(values.capex.value) : null
    return { symbol, source, company: data.entityName, leverage, annual: {
        start: revenue.start, end: revenue.end, filed: revenue.filed, source: secUrl(id, revenue.accn), values, fcf,
    } }
}

const num = value => value === null || value === '' || value === undefined || typeof value === 'boolean' ?
    null : Number.isFinite(Number(value)) ? Number(value) : null

function asArray(value) {
    if (Array.isArray(value)) return value
    if (typeof value !== 'string') return []
    try { return JSON.parse(value) } catch { return [] }
}

export function decodeContracts(payload, now) {
    return (payload.events ?? []).flatMap(event => {
        if (!validSlug.test(event.slug ?? '') || typeof event.title !== 'string') return []
        const contracts = (event.markets ?? []).flatMap(market => {
            const expiration = new Date(market.endDate)
            if (!market.active || market.closed || +expiration <= +now || !Number.isFinite(+expiration) ||
                typeof market.question !== 'string') return []
            const outcomes = asArray(market.outcomes)
            if (outcomes.length !== 2 || outcomes[0] !== 'Yes' || outcomes[1] !== 'No') return []
            const prices = asArray(market.outcomePrices)
            const bid = num(market.bestBid)
            const ask = num(market.bestAsk)
            const quote = bid !== null && ask !== null && bid >= 0 && ask <= 1 && ask >= bid
            const spread = quote ? ask - bid : null
            const implied = quote ? (bid + ask) / 2 : num(prices[0])
            if (implied === null || implied < 0 || implied > 1) return []
            const liquidity = num(market.liquidityNum ?? market.liquidity)
            const volume24h = num(market.volume24hr)
            const updated = new Date(market.updatedAt)
            const age = +now - +updated
            const flags = []
            if (!quote) flags.push('brak pełnego bid/ask')
            if (liquidity === null || liquidity < 10_000) flags.push('płynność poniżej 10 000 USD lub brak odczytu')
            if (spread !== null && spread > 0.05) flags.push('spread powyżej 5 p.p.')
            if (!Number.isFinite(age) || age < -120_000 || age > 86_400_000) flags.push('czas aktualizacji poza zakresem')
            return [{ question: market.question, event: event.title, source: 'https://polymarket.com/event/' + event.slug,
                endDate: expiration.toISOString(), resolutionSource: market.resolutionSource || null,
                rules: typeof market.description === 'string' ? market.description : null, liquidity, volume24h,
                updatedAt: Number.isFinite(+updated) ? updated.toISOString() : null,
                implied, bid: quote ? bid : null, ask: quote ? ask : null, spread,
                method: quote ? 'midpoint bid/ask' : 'cena Yes od dostawcy',
                usable: flags.length === 0, flags }]
        })
        return contracts.length ? [{ title: event.title, source: 'https://polymarket.com/event/' + event.slug,
            contracts: contracts.slice(0, 18) }] : []
    })
}

export async function predictionMarkets(query, now) {
    const url = 'https://gamma-api.polymarket.com/public-search?' + new URLSearchParams({
        q: query, events_status: 'active', limit_per_type: '4', search_profiles: 'false', search_tags: 'false',
    })
    return { query, source: 'https://docs.polymarket.com/api-reference/search/search-markets-events-and-profiles',
        observedAt: now.toISOString(), events: decodeContracts(JSON.parse(await download(url)), now),
        interpretation: 'Procent opisuje cenę kontraktu na wskazane zdarzenie. Próg płynności i spreadu to filtry jakości odczytu.' }
}

function xmlText(text) {
    const entities = { amp: '&', gt: '>', lt: '<', quot: '"', apos: "'" }
    return text.replace(/&(amp|gt|lt|quot|apos);/g, (_, key) => entities[key])
}

function readVideoRows(node, rows) {
    if (!node || typeof node !== 'object' || rows.length >= 18) return
    const video = node.videoRenderer ?? node.gridVideoRenderer
    const model = node.lockupViewModel
    const id = video?.videoId ?? model?.contentId
    const title = video?.title?.simpleText ?? video?.title?.runs?.map(run => run.text).join('') ??
        model?.metadata?.lockupMetadataViewModel?.title?.content
    if (mediaId.test(id ?? '') && typeof title === 'string' && !rows.some(row => row.id === id)) {
        rows.push({ id, title })
    }
    for (const value of Object.values(node)) readVideoRows(value, rows)
}

async function videoMetadata(id) {
    const url = 'https://www.youtube.com/watch?v=' + id
    const page = await download(url, { timeout: 7 })
    const iso = page.match(/<meta\s+itemprop="(?:uploadDate|datePublished)"\s+content="([^"]+)"/i)?.[1] ??
        page.match(/"publishDate":"(\d{4}-\d{2}-\d{2}[^"]*)"/)?.[1]
    return iso && Number.isFinite(+new Date(iso)) ? iso : null
}

export async function videos(key, now, limit = 4) {
    const channel = assetChannels[key] ?? (/^UC[A-Za-z0-9_-]{22}$/.test(key) ? { name: key, id: key } : null)
    if (!channel) throw new Error('Podaj MU, NVDA albo identyfikator kanału YouTube zaczynający się od UC.')
    const source = 'https://www.youtube.com/channel/' + channel.id + '/videos'
    const rss = 'https://www.youtube.com/xml/feeds/videos.xml?channel_id=' + channel.id
    let entries = []
    try {
        const xml = await download(rss, { timeout: 6 })
        entries = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map(([, item]) => ({
            id: item.match(/<yt:videoId>([^<]+)<\/yt:videoId>/)?.[1],
            title: xmlText(item.match(/<title>([^<]+)<\/title>/)?.[1] ?? ''),
            publishedAt: item.match(/<published>([^<]+)<\/published>/)?.[1] ?? null,
        })).filter(item => mediaId.test(item.id ?? '') && item.title)
    } catch {}
    const fromFeed = entries.length > 0
    if (!fromFeed) {
        const page = await download(source, { timeout: 8 })
        const initial = page.match(/var ytInitialData = ([\s\S]+?);<\/script>/)?.[1]
        if (!initial) throw new Error('Kanał chwilowo niedostępny w czytniku')
        readVideoRows(JSON.parse(initial).contents, entries)
    }
    const shortlist = entries.slice(0, limit)
    const meta = fromFeed ? [] : await Promise.allSettled(shortlist.map(item => videoMetadata(item.id)))
    return { channel: channel.name, source, via: fromFeed ? 'Atom' : 'publiczna lista kanału', observedAt: now.toISOString(),
        items: shortlist.flatMap((item, i) => {
            const publishedAt = item.publishedAt ?? (meta[i]?.status === 'fulfilled' ? meta[i].value : null)
            if (publishedAt && +new Date(publishedAt) > +now) return []
            return [{ title: item.title, publishedAt, url: 'https://www.youtube.com/watch?v=' + item.id }]
        }),
    }
}

export async function videoInfo(input) {
    let id = input
    if (!mediaId.test(id)) {
        let url
        try { url = new URL(input) } catch { throw new Error('Podaj adres YouTube lub ID filmu.') }
        if (url.protocol !== 'https:' || !['youtube.com','www.youtube.com','m.youtube.com','youtu.be'].includes(url.hostname)) {
            throw new Error('Podaj adres HTTPS do publicznego filmu na YouTube.')
        }
        id = url.searchParams.get('v') ?? url.pathname.split('/').filter(Boolean).at(-1)
        if (!mediaId.test(id ?? '')) throw new Error('Brak poprawnego ID filmu.')
    }
    const source = 'https://www.youtube.com/watch?v=' + id
    const page = await download(source, { timeout: 9, maxBuffer: 8_000_000 })
    const playerJson = page.match(/(?:var ytInitialPlayerResponse\s*=\s*)([\s\S]+?);<\/script>/)?.[1]
    const player = playerJson ? JSON.parse(playerJson) : {}
    const details = player.videoDetails
    const micro = player.microformat?.playerMicroformatRenderer
    const title = details?.title ?? page.match(/<meta\s+(?:name|property)="(?:title|og:title)"\s+content="([^"]+)"/i)?.[1]
    if (!title) throw new Error('Metadane filmu nie są publicznie dostępne w odczycie.')
    const description = details?.shortDescription ?? micro?.description?.simpleText ?? ''
    const words = description.trim().split(/\s+/).filter(Boolean)
    const publishedAt = micro?.publishDate ?? micro?.uploadDate ??
        page.match(/<meta\s+itemprop="(?:uploadDate|datePublished)"\s+content="([^"]+)"/i)?.[1] ?? null
    return { title: xmlText(title), source, channel: details?.author ?? micro?.ownerChannelName ?? null,
        publishedAt, descriptionExcerpt: words.slice(0, 24).join(' ') + (words.length > 24 ? '…' : ''),
        chapterMarks: description.split(/\r?\n/).map(line => line.match(/^\s*(\d{1,2}:\d{2}(?::\d{2})?)\b/)?.[1]).filter(Boolean).slice(0, 22),
        captionLanguages: [...new Set((player.captions?.playerCaptionsTracklistRenderer?.captionTracks ?? [])
            .map(track => track.languageCode).filter(Boolean))],
        observedAt: new Date().toISOString(),
    }
}

function financeTable(page, heading) {
    const start = page.indexOf('>' + heading + '<')
    if (start < 0) return null
    const tail = page.slice(start)
    const match = tail.match(/<table\b[^>]*>[\s\S]*?<\/table>/i)
    if (!match || match.index > 8_000) return null
    const mode = tail.slice(0, match.index).match(/<input\b(?=[^>]*\bchecked\b)[^>]*\bvalue="(gaap|nongaap)"/i)?.[1]
    const rows = [...match[0].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(([, html]) => (
        [...html.matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map(([, content]) =>
            xmlText(content.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()))
    )).filter(row => row.length)
    return rows.length ? { mode, rows } : null
}

// Yahoo prints large figures with K/M/B/T suffixes ("61.72B"); "--" and anything else unreadable becomes null.
const scales = { K: 3, M: 6, B: 9, T: 12 }
export function scaledNumber(value) {
    const match = typeof value === 'string' ? value.replaceAll(',', '').trim().match(/^(-?\d+(?:\.\d+)?)([KMBT])?$/i) : null
    return match ? Number(match[1] + 'e' + (match[2] ? scales[match[2].toUpperCase()] : 0)) : null
}

export async function estimates(symbol, now) {
    const source = 'https://finance.yahoo.com/quote/' + encodeURIComponent(symbol) + '/analysis/'
    const page = await download(source, { timeout: 10, maxBuffer: 8_000_000 })
    const trend = financeTable(page, 'EPS Trend')
    const currency = companies[symbol]?.currency ?? 'USD'
    const reportedCurrency = trend?.rows[0]?.[0].match(/\b[A-Z]{3}\b/g)?.at(-1)
    if (reportedCurrency !== currency) throw new Error('Brak tabeli prognoz EPS w ' + currency + '.')
    const counts = financeTable(page, 'Earnings Estimate')
    const revisions = financeTable(page, 'EPS Revisions')
    const revenue = financeTable(page, 'Revenue Estimate')
    const labels = trend.rows[0]
    const lookup = name => trend.rows.find(row => row[0] === name)
    const amountAt = (row, i) => num(row?.[i]?.replaceAll(',', ''))
    // The period is matched by its column label, so a table with a different column order cannot shift values.
    const cell = (table, name, label, read = amountAt) => {
        const column = table ? table.rows[0].indexOf(label) : -1
        return column > 0 ? read(table.rows.find(row => row[0] === name), column) : null
    }
    const revenueCurrency = revenue?.rows[0][0].match(/\b([A-Z]{3})\b/)?.[1] ?? null
    const periods = labels.slice(1).flatMap((label, offset) => {
        const i = offset + 1
        const current = amountAt(lookup('Current Estimate'), i)
        if (current === null || !/(Current|Next) (Year|Qtr\.)/.test(label)) return []
        const analysts = counts && counts.mode === trend.mode && counts.rows[0][i] === label ?
            amountAt(counts.rows.find(row => row[0] === 'No. of Analysts'), i) : null
        const sameBasis = counts && counts.mode === trend.mode
        const avgRevenue = cell(revenue, 'Avg. Estimate', label, (row, column) => scaledNumber(row?.[column]))
        return [{ period: label, annual: label.includes('Year'), current, analysts,
            history: Object.fromEntries([7,30,60,90].map(days => [days, amountAt(lookup(days+' Days Ago'), i)])),
            low: sameBasis ? cell(counts, 'Low Estimate', label) : null,
            high: sameBasis ? cell(counts, 'High Estimate', label) : null,
            revisionsUp7: cell(revisions, 'Up Last 7 Days', label),
            revisionsUp30: cell(revisions, 'Up Last 30 Days', label),
            revisionsDown7: cell(revisions, 'Down Last 7 Days', label),
            revisionsDown30: cell(revisions, 'Down Last 30 Days', label),
            revenueAvg: avgRevenue, revenueCurrency: avgRevenue === null ? null : revenueCurrency,
        }]
    })
    if (!periods.length) throw new Error('Brak wartości prognoz EPS.')
    const daysAfterSplit = (Date.parse(nyDate.format(now)) - Date.parse(sandiskSplit.date)) / 86400000
    const basisWarning = symbol === 'SNDK' && daysAfterSplit >= 0 && daysAfterSplit < 90 ?
        'Podstawa EPS po splicie 8:1 wymaga sprawdzenia. Porównania w tabeli wstrzymane.' : null
    return { symbol, source, currency, observedAt: now.toISOString(), basisWarning, mode: trend.mode === 'nongaap' ?
        'skorygowany EPS' : trend.mode === 'gaap' ? 'GAAP EPS' : 'EPS z tabeli źródła', periods }
}

