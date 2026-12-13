import { createHash, randomUUID } from 'node:crypto'
import { linkSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { isWeekday, nyDate, regularClose, regularOpen } from './sesje.mjs'

const minute = 60_000
const dayMs = 86_400_000
const xFreshMs = 90 * minute
const beforeOpenMs = (5 * 60 + 30) * minute
const equivalentWindowMs = 5 * minute
const baselineMinSessions = 3
const baselineLookback = 10
const cftc = 'cftc_tff_nq'
const occ = 'occ_options_mu_0_7d'
const expectedSources = ['fidelity', 'nasdaq-rtat10', 'defiance-muz', cftc, occ]
const scopes = new Map([['defiance-muz', ['MU']], [occ, ['MU']]])
const watchHandles = ['_halaltrader_', 'cmsinvests', 'jtsla4', 'thenewmoney_app']
const defaultSymbols = ['VRT', 'MU', 'INTC', 'GOOGL', 'NBIS', 'SNDK', 'MSFT', 'AVGO', 'NVDA', 'GEV', 'MRVL', 'META', 'AMD', 'SMH']
const statementTypes = ['buy', 'sell', 'hold', 'opinion']
const sourceKey = /^[a-z0-9][a-z0-9._-]{0,63}$/
const ticker = /^[A-Z][A-Z0-9.-]{0,11}$/
const numericFields = ['sharesOutstanding', 'nav', 'retailActivity', 'retailSentiment']
const pctFields = ['buyPct', 'sellPct']
const orderFields = ['buyOrders', 'sellOrders']
const statementPatterns = [
    ['buy', /^(?:i (?:just |recently )?(?:bought|added|purchased)|i(?:'ve| have) (?:just )?(?:bought|added|purchased)|(?:kupił[ea]m|dokupił[ea]m))\b/iu],
    ['sell', /^(?:i (?:just |recently )?(?:sold|trimmed|closed my position)|i(?:'ve| have) (?:just )?(?:sold|trimmed)|(?:sprzedał[ea]m|zredukował[ea]m))\b/iu],
    ['hold', /^(?:i (?:still )?hold|i(?:'m| am) (?:still )?holding|trzymam|nadal trzymam)\b/iu],
]

const scenarioQuestions = {
    framing: 'Potraktuj poniższe scenariusze jako hipotezy. Z obserwacji wyprowadź warunkową hipotezę, z horyzontem, wskazaniem obserwowalnego warunku, który ją podważy, źródłem do sprawdzenia i opisem niepewności. Wskaż brak dowodu, gdy nie da się uzasadnić kierunku.',
    ordinaryShares: 'Jeżeli widoczna aktywność zleceń lub uwaga współwystąpi z ruchem akcji, co pozwoli odróżnić podążanie za impulsem od odwrócenia? Jak zachowają się cena i wolumen względem SMH po katalizatorze i co zaneguje ocenę?',
    optionsNearExpiry: 'Jeżeli potwierdzono termin wygaśnięcia, ceny wykonania, płynność oraz ekspozycję, jak mogą zmieniać się delta, wartość czasowa i skutki rolowania przy ruchach w obie strony? Jak odróżnisz efekt wygaśnięcia od reakcji na wiadomość?',
    volatilityTargetFund: 'Jeżeli znany jest mechanizm konkretnego funduszu kontrolującego zmienność, jak mogłaby zmienić się jego ekspozycja po wzroście i po spadku mierzonej zmienności, z uwzględnieniem harmonogramu i limitów? Jaka publiczna obserwacja podważy ten mechanizm? Dzienna dźwignia ETF-u sama nie wskazuje, że fundusz celuje w poziom zmienności.',
    dealerOptional: 'Tylko przy danych o ekspozycji rozważ obie hipotezy. W dodatniej gammie zabezpieczenia mogą działać przeciw ruchowi, w ujemnej mogą za nim podążać. Jak rozróżnisz te reżimy bez zakładania znaku gammy, pozycji ani udziału dealerów w obrocie?',
    limits: 'Źródła nie ustalają wieku, dźwigni ani kapitału inwestorów, nie łączą kont z pozycjami, a wpisy są deklaracjami. Zastosuj limity papierowej próby bez dźwigni. Nie zwiększaj pozycji na podstawie samej uwagi, nominalnego przepływu ani założenia o ekspozycji.',
}

const observationLimits = 'Źródła obejmują próbki rachunków, obrotu lub autorów i nie ustalają wieku, kapitału, dźwigni ani pozycji inwestorów. Zlecenia Fidelity liczymy według sztuk, bez informacji o ich wartości lub liczbie klientów.'

const iso = time => new Date(time).toISOString()
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const sortText = (a, b) => a < b ? -1 : a > b ? 1 : 0
const unique = values => [...new Set(values)].sort(sortText)
const count = value => Number.isSafeInteger(value) && value >= 0
const localDay = time => nyDate.format(new Date(time))
const beforeDay = day => iso(Date.parse(day + 'T12:00Z') - dayMs).slice(0, 10)

function validDay(value) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
    const time = Date.parse(value + 'T12:00Z')
    return Number.isFinite(time) && iso(time).slice(0, 10) === value
}

function timeOf(value) {
    if (value instanceof Date || typeof value === 'number') return +new Date(value)
    if (typeof value === 'string' && validDay(value.slice(0, 10)) &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) return Date.parse(value)
    return NaN
}

function requireTime(value) {
    const time = timeOf(value)
    if (!Number.isFinite(time) || time < 0) throw new TypeError('Wymagany czas ze strefą lub znacznikiem UTC.')
    return time
}

function httpsUrl(value) {
    if (typeof value !== 'string') return null
    try {
        const url = new URL(value)
        return url.protocol === 'https:' && !url.username && !url.password ? url : null
    } catch { return null }
}

function futuresRow(row) {
    if (row?.symbol !== 'NQ' || row.scope !== 'index_futures' || !count(row.openInterest) || !row.openInterest) return null
    const {symbol, scope, openInterest} = row
    if (row.contractCode != null && row.contractCode !== '209742') return null
    const result = {symbol, scope, contractName: 'CME E-mini Nasdaq-100', contractCode: '209742', openInterest}
    for (const group of ['dealer', 'assetManagers', 'leveragedFunds']) {
        const {long, short, spreading} = row[group] ?? {}
        if (![long, short, spreading].every(count) || long + spreading > openInterest || short + spreading > openInterest) return null
        result[group] = {long, short, spreading}
    }
    return result
}

function optionsRow(row, sessionDate) {
    if (row?.symbol !== 'MU' || row.scope !== 'equity_options' || row.minDte !== 0 || row.maxDte !== 7 ||
        !Array.isArray(row.expirations) || !row.expirations.length || !validDay(sessionDate)) return null
    const {symbol, scope, callVolume, putVolume, grossVolume, minDte, maxDte} = row
    if (![callVolume, putVolume, grossVolume].every(count) || callVolume + putVolume !== grossVolume) return null
    const start = Date.parse(sessionDate + 'T00:00Z')
    const validExpiry = date => validDay(date) && date >= sessionDate && Date.parse(date + 'T00:00Z') <= start + 7 * dayMs
    if (!row.expirations.every(validExpiry) || (row.volumeUnit != null && row.volumeUnit !== 'contracts')) return null
    const expirations = unique(row.expirations)
    const result = {symbol, scope, callVolume, putVolume, grossVolume, minDte, maxDte, expirations,
        volumeUnit: 'contracts', openInterest: null}
    if (row.noRecordDates != null) {
        if (!Array.isArray(row.noRecordDates) || !row.noRecordDates.every(date => validExpiry(date) && !expirations.includes(date)) ||
            unique(expirations.concat(row.noRecordDates)).length !== 8) return null
        result.noRecordDates = unique(row.noRecordDates)
    }
    if (Array.isArray(row.reportedExchanges)) {
        result.reportedExchanges = unique(row.reportedExchanges.filter(code => typeof code === 'string' && /^[A-Z0-9]{1,8}$/i.test(code)))
    }
    return result
}

function sourceRow(row, source, sessionDate) {
    if (source === cftc) return futuresRow(row)
    if (source === occ) return optionsRow(row, sessionDate)
    if (!ticker.test(row?.symbol ?? '')) return null
    const result = {symbol: row.symbol}
    for (const name of numericFields) if (Number.isFinite(row[name])) result[name] = row[name]
    for (const name of pctFields) if (Number.isFinite(row[name]) && row[name] >= 0 && row[name] <= 100) result[name] = row[name]
    for (const name of orderFields) if (count(row[name])) result[name] = row[name]
    if (source === 'fidelity') {
        result.metric = 'orders'
        if (count(row.rank) && row.rank > 0 && row.rank <= 6) result.rank = row.rank
    }
    if (ticker.test(row.fundSymbol ?? '')) {
        result.fundSymbol = row.fundSymbol
        const targetDailyLeverage = row.targetDailyLeverage ?? row.leverage
        if (Number.isFinite(targetDailyLeverage)) result.targetDailyLeverage = targetDailyLeverage
        if (/^[A-Z]{3}$/.test(row.currency ?? '')) result.currency = row.currency
        if (typeof row.shareBasis === 'string' && row.shareBasis.trim()) result.shareBasis = row.shareBasis
        const basisUrl = httpsUrl(row.shareBasisSource)
        if (result.shareBasis && row.shareBasisVerified === true && basisUrl) {
            result.shareBasisVerified = true
            result.shareBasisSource = basisUrl.href
        }
        const splitUrl = httpsUrl(row.split?.url)
        if (validDay(row.split?.sessionDate) && Number.isFinite(row.split?.factor) && row.split.factor > 0 && splitUrl) {
            result.split = {sessionDate: row.split.sessionDate, factor: row.split.factor, url: splitUrl.href}
        }
    }
    return result
}

function sourceSnapshot(raw) {
    if (typeof raw?.source !== 'string' || !sourceKey.test(raw.source)) return null
    const {source} = raw
    const url = httpsUrl(raw.url)?.href ?? null
    const at = timeOf(raw.asOf)
    const asOf = Number.isFinite(at) ? iso(at) : null
    const published = timeOf(raw.publishedAt)
    const publishedAt = Number.isFinite(published) ? iso(published) : null
    const modified = timeOf(raw.datasetModifiedAt)
    const datasetModifiedAt = Number.isFinite(modified) ? iso(modified) : null
    const sessionDate = validDay(raw.sessionDate) ? raw.sessionDate : asOf ? localDay(at) : null
    const positionDate = validDay(raw.positionDate) ? raw.positionDate : null
    const rawRows = Array.isArray(raw.rows) ? raw.rows : []
    const rows = rawRows.map(row => sourceRow(row, source, sessionDate)).filter(Boolean)
        .sort((a, b) => sortText(JSON.stringify(a), JSON.stringify(b)))
    const daily = raw.frequency === 'daily' || source === 'fidelity' || source === occ || rows.some(row => row.fundSymbol)
    const frequency = source === cftc || raw.frequency === 'weekly' ? 'weekly' : daily ? 'daily' : 'intraday'
    const validRows = source === cftc || source === occ ? rows.length === 1 : rows.length > 0
    const status = raw.status === 'ok' && url && validRows ? 'ok' : 'unavailable'
    return {source, url, asOf, publishedAt, datasetModifiedAt, sessionDate, positionDate, frequency, status,
        asOfKind: typeof raw.asOfKind === 'string' ? raw.asOfKind : null,
        methodology: String(raw.methodology ?? '').slice(0, 400), timing: String(raw.timing ?? '').slice(0, 400),
        coverage: String(raw.coverage ?? '').slice(0, 400),
        error: status === 'unavailable' ? String(raw.error ?? 'Brak odczytu').slice(0, 240) : null, rows: status === 'ok' ? rows : []}
}

function validPostLink(raw, handle) {
    const url = httpsUrl(raw.url)
    if (!url || !['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'].includes(url.hostname)) return null
    const match = /^\/([a-z0-9_]{1,15})\/status\/([1-9][0-9]{14,21})(?:\/(?:photo|video)\/\d+)?\/?$/i.exec(url.pathname)
    if (match?.[1].toLowerCase() !== handle || (raw.id && raw.id !== match[2])) return null
    return {id: match[2], url: 'https://x.com/' + handle + '/status/' + match[2]}
}

function linkedArticle(link) {
    const url = httpsUrl(link)
    if (!url || url.hostname === 'pic.twitter.com') return null
    url.hash = ''
    for (const key of [...url.searchParams.keys()]) {
        if (/^(?:utm_.+|fbclid|gclid|ref_src)$/i.test(key)) url.searchParams.delete(key)
    }
    url.searchParams.sort()
    return url.href.replace(/\/(?=\?|$)/, '')
}

function symbolsIn(text, allowed) {
    const explicit = [...text.matchAll(/\$([A-Za-z][A-Za-z0-9]*(?:[.-][A-Za-z0-9]+)*)(?![A-Za-z0-9])/g)]
        .map(([, value]) => value.toUpperCase())
    const bare = [...text.matchAll(/\b[A-Z][A-Z0-9]{2,9}\b/g)].map(([value]) => value)
    if (/\bMicron(?: Technology)?\b/i.test(text)) explicit.push('MU')
    return unique(explicit.concat(bare).filter(value => allowed.has(value)))
}

function statementOf(text, tickers) {
    if (tickers.length !== 1) return 'opinion'
    const candidate = text.replace(/^\s*\$[\w.-]+[\s,:–—-]+/, '').trim().replaceAll('’', "'")
    return statementPatterns.find(([, pattern]) => pattern.test(candidate))?.[0] ?? 'opinion'
}

function socialPost(raw, handle, allowedSymbols, through, observedAt) {
    const original = raw.kind === 'wpis autora' || raw.kind === 'original' || raw.isOriginal === true
    if (!original || raw.isRepost || raw.isRetweet || raw.isQuote || raw.retweetedStatus || raw.quotedStatus) return null
    const canonical = validPostLink(raw, handle)
    const published = timeOf(raw.publishedAt)
    if (!canonical || !Number.isFinite(published) || published > through) return null
    const text = String(raw.text ?? '').normalize('NFKC')
    if (/^\s*(?:RT\s+@|retweet\b|repost\b|udostępniam\b)|https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/\S+\/status(?:es)?\//iu.test(text)) return null
    const links = unique([...text.matchAll(/https:\/\/[^\s<>"'()]+/gi)].map(([link]) => linkedArticle(link.replace(/[.,!?;]+$/, ''))).filter(Boolean))
    const prose = text.replace(/(?:https?:\/\/|pic\.twitter\.com\/)\S+/gi, '').trim()
    const normalized = prose.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, ' ').replace(/\s+/g, ' ').trim()
    if (!normalized) return null
    const symbols = symbolsIn(prose, allowedSymbols)
    return {...canonical, author: handle, observedAt, publishedAt: iso(published), symbols,
        textHash: digest(normalized), links: links.map(digest), statement: statementOf(prose, symbols)}
}

function handlesFrom(values) {
    return unique((Array.isArray(values) ? values : []).map(value => String(value?.handle ?? value).replace(/^@/, '').toLowerCase())
        .filter(value => watchHandles.includes(value)))
}

function oldestFirst(a, b) {
    return sortText(a.observedAt, b.observedAt) || sortText(a.publishedAt ?? '', b.publishedAt ?? '') || sortText(a.id ?? '', b.id ?? '')
}

function postList(polls, postsOf, symbols, windowStart, windowEnd, timed) {
    const ids = new Set(polls.flatMap(poll => poll.ids))
    const posts = [...ids].map(postsOf).filter(post => timed.includes(post.author) &&
        Date.parse(post.publishedAt) >= windowStart && Date.parse(post.publishedAt) <= windowEnd).sort(oldestFirst)
    return Object.fromEntries(symbols.map(symbol => {
        const original = [], textSeen = new Set(), linksSeen = new Set()
        for (const post of posts) {
            if (!post.symbols.includes(symbol)) continue
            const duplicate = textSeen.has(post.textHash) || post.links.some(link => linksSeen.has(link))
            textSeen.add(post.textHash)
            for (const link of post.links) linksSeen.add(link)
            if (!duplicate) original.push(post)
        }
        return [symbol, {authors: new Set(original.map(post => post.author)).size,
            byStatement: Object.fromEntries(statementTypes.map(statement => [statement,
                new Set(original.filter(post => post.statement === statement).map(post => post.author)).size])),
            posts: original.map(({id, author, url, publishedAt, observedAt, statement}) =>
                ({author, url, publishedAt, observedAt, statement, evidenceId: 'retail:x:' + id}))}]
    }))
}

function fundFlow(row, prior, currentDay, priorEvidence) {
    const observationOnly = reason => ({status: 'observation-only', reason})
    if (!prior || !row.currency || row.currency !== prior.currency || !(row.nav > 0) ||
        !(row.sharesOutstanding > 0) || !(prior.sharesOutstanding > 0)) {
        return observationOnly('Brak porównywalnych danych o jednostkach i NAV z poprzedniej sesji.')
    }
    const split = row.split?.sessionDate === currentDay ? row.split : null
    const sameBasis = row.shareBasisVerified && prior.shareBasisVerified && row.shareBasis === prior.shareBasis
    if (!split && !sameBasis) return observationOnly('Brak potwierdzenia wspólnej podstawy jednostek po splitach.')
    const previousSharesAdjusted = split ? prior.sharesOutstanding * split.factor : prior.sharesOutstanding
    const estimatedFlow = (row.sharesOutstanding - previousSharesAdjusted) * row.nav
    if (!(previousSharesAdjusted > 0) || !Number.isFinite(estimatedFlow)) return observationOnly('Nie można obliczyć zmiany jednostek.')
    return {status: 'estimate', estimatedFlow, currency: row.currency, previousSharesAdjusted,
        method: 'Zmiana liczby jednostek po korekcie splitu × bieżący NAV.',
        priorEvidence, basisUrls: split ? [split.url] : unique([row.shareBasisSource, prior.shareBasisSource])}
}

function evidenceIdsOf(sources, social) {
    const sourceIds = sources.flatMap(source => source.rows.flatMap(row => [row.evidenceId, row.fundFlow?.priorEvidence?.evidenceId]))
    const socialIds = Object.values(social.bySymbol).flatMap(symbol => {
        const recent = symbol.posts.map(post => post.evidenceId)
        const comparison = (symbol.baseline.samples ?? []).flatMap(sample => sample.posts.map(post => post.evidenceId))
        return recent.concat(comparison)
    })
    return unique(sourceIds.concat(socialIds).filter(Boolean))
}

export function forRetailSymbol(context, symbol) {
    if (!context) return context
    const {sources, social} = context.observations
    const oneSymbolSources = sources.filter(source => !scopes.has(source.source) || scopes.get(source.source).includes(symbol)).map(source => ({
        ...source, rows: source.rows.filter(row => row.symbol === symbol || source.source === cftc),
        ...(source.missingSymbols ? {missingSymbols: source.missingSymbols.filter(missing => missing === symbol)} : {}),
    }))
    const bySymbol = Object.hasOwn(social.bySymbol, symbol) ? {[symbol]: social.bySymbol[symbol]} : {}
    const oneSymbolSocial = {...social, bySymbol}
    return {...context, observations: {...context.observations, sources: oneSymbolSources, social: oneSymbolSocial},
        evidenceIds: evidenceIdsOf(oneSymbolSources, oneSymbolSocial)}
}

export function openRetailJournal(directory, {isSession = isWeekday, closeSession = regularClose,
    confirmedSymbols = defaultSymbols, sources = expectedSources} = {}) {
    const root = resolve(directory)
    const allowedSymbols = new Set(confirmedSymbols)
    const knownSources = unique(sources.filter(source => sourceKey.test(source)))
    const files = new Map()

    function read(name) {
        if (!files.has(name)) files.set(name, JSON.parse(readFileSync(join(root, name), 'utf8')))
        return files.get(name)
    }

    function write(name, value) {
        if (files.has(name)) return files.get(name)
        mkdirSync(root, {recursive: true})
        const temp = join(root, '.' + randomUUID() + '.tmp')
        writeFileSync(temp, JSON.stringify(value) + '\n', {flag: 'wx', flush: true})
        try {
            // A hard link publishes the complete file and cannot overwrite an earlier observation.
            linkSync(temp, join(root, name))
            files.set(name, value)
        } catch (error) {
            if (error.code !== 'EEXIST') throw error
        } finally { unlinkSync(temp) }
        return read(name)
    }

    function polls(kind, cutoff) {
        let entries
        try { entries = readdirSync(root) }
        catch (error) { if (error.code === 'ENOENT') return []; throw error }
        const prefix = kind + '-poll-'
        return entries.filter(name => name.startsWith(prefix) && name.endsWith('.json') &&
            Number(name.slice(prefix.length, name.indexOf('-', prefix.length))) <= cutoff)
            .map(read).sort(oldestFirst)
    }

    function recordSources(results, seenAt = Date.now()) {
        const observed = requireTime(seenAt)
        for (const raw of results ?? []) {
            let snapshot = sourceSnapshot(raw)
            if (!snapshot) continue
            const timed = timeOf(raw.observedAt)
            const observedAt = iso(Number.isFinite(timed) ? Math.max(observed, timed) : observed)
            if (snapshot.status === 'ok' && !validSource(snapshot, observedAt, Date.parse(observedAt))) {
                snapshot = {...snapshot, status: 'unavailable', rows: [], error: 'Rzeczywista dostępność danych za ten okres jest niepotwierdzona.'}
            }
            const {source, url, asOf, publishedAt, sessionDate, positionDate, frequency, status, rows, error} = snapshot
            const hash = digest({source, url, asOf, publishedAt, sessionDate, positionDate, frequency, status, rows, error})
            const saved = write('source-data-' + hash + '.json', {...snapshot, observedAt})
            const pollAt = Math.max(Date.parse(observedAt), Date.parse(saved.observedAt))
            write('source-poll-' + pollAt + '-' + hash + '.json', {observedAt: iso(pollAt), hash, source: snapshot.source})
        }
    }

    function recordSocial(snapshot, seenAt = Date.now()) {
        const observed = requireTime(seenAt)
        const providedThrough = timeOf(snapshot?.through ?? snapshot?.at)
        const through = Number.isFinite(providedThrough) ? Math.min(providedThrough, observed) : observed
        const accounts = Array.isArray(snapshot?.accounts) ? snapshot.accounts : null
        const posts = accounts ? accounts.flatMap(account => account?.posts ?? []) : Array.isArray(snapshot?.posts) ? snapshot.posts : []
        const errors = Object.keys(snapshot?.errors ?? {}).filter(handle => watchHandles.includes(handle) || handle === 'lista').sort(sortText)
        const covered = handlesFrom(accounts ?? snapshot?.covered).filter(handle => !errors.includes(handle))
        const timed = accounts ? covered.filter(handle => posts.some(post => post?.handle?.toLowerCase() === handle &&
            Number.isFinite(timeOf(post.publishedAt)) && timeOf(post.publishedAt) <= through && validPostLink(post, handle))) : covered
        const observedAt = iso(observed)
        const ids = []
        for (const raw of posts) {
            const author = String(raw?.handle ?? '').toLowerCase()
            if (!timed.includes(author)) continue
            const post = socialPost(raw, author, allowedSymbols, through, observedAt)
            if (!post) continue
            const saved = write('x-post-' + post.id + '.json', post)
            if (saved.observedAt <= observedAt) ids.push(post.id)
        }
        const poll = {observedAt, through: iso(through), covered, timed, errors, ids: unique(ids)}
        write('x-poll-' + observed + '-' + digest(poll) + '.json', poll)
    }

    function previousSession(day) {
        for (let prior = beforeDay(day), i = 0; i < 14; prior = beforeDay(prior), i++) if (isSession(prior)) return prior
        return null
    }

    function lastClosedSession(cutoff) {
        const day = localDay(cutoff)
        return isSession(day) && cutoff >= closeSession(day) ? day : previousSession(day)
    }

    function validSource(snapshot, observedAt, cutoff) {
        if (snapshot.status !== 'ok' || !snapshot.asOf) return false
        const asOf = Date.parse(snapshot.asOf)
        const observed = Date.parse(observedAt)
        if (observed > cutoff || asOf > observed) return false
        const published = Date.parse(snapshot.publishedAt)
        if (Number.isFinite(published) && !(asOf <= published && published <= observed)) return false
        if (snapshot.source === cftc) {
            return Boolean(snapshot.positionDate && snapshot.positionDate === snapshot.sessionDate && localDay(asOf) === snapshot.positionDate)
        }
        if (snapshot.frequency === 'daily') {
            const day = snapshot.sessionDate
            return Boolean(day && isSession(day) && localDay(asOf) === day && asOf >= closeSession(day))
        }
        return true
    }

    function sourceHistory(cutoff) {
        const result = new Map()
        for (const poll of polls('source', cutoff)) {
            const snapshot = read('source-data-' + poll.hash + '.json')
            if (snapshot.observedAt > poll.observedAt) continue
            const list = result.get(poll.source) ?? []
            list.push({...snapshot, hash: poll.hash, pollAt: poll.observedAt})
            result.set(poll.source, list)
        }
        return result
    }

    const rowId = (point, row) => 'retail:' + point.source + ':' + point.hash.slice(0, 16) + ':' + (row.fundSymbol ?? row.symbol)
    function stale(snapshot, cutoff) {
        if (snapshot.frequency === 'weekly') return cutoff - Date.parse(snapshot.asOf) > 11 * dayMs
        if (snapshot.frequency !== 'daily') return cutoff - Date.parse(snapshot.asOf) > dayMs
        const last = lastClosedSession(cutoff)
        const expected = last && snapshot.source === 'nasdaq-rtat10' ? previousSession(last) : last
        return Boolean(expected && snapshot.sessionDate < expected)
    }

    function observationAt(cutoff, symbol = 'MU', {sessionDate} = {}) {
        cutoff = requireTime(cutoff)
        if (!allowedSymbols.has(symbol) || (sessionDate != null && !validDay(sessionDate))) return null
        const snapshots = sourceHistory(cutoff).get('fidelity') ?? []
        const snapshot = snapshots.findLast(point => (!sessionDate || point.sessionDate === sessionDate) &&
            validSource(point, point.pollAt, cutoff))
        if (!snapshot) return null
        const row = snapshot.rows.find(row => row.symbol === symbol)
        if (!row || !Number.isFinite(row.buyPct)) return null
        const {source, url, coverage, sessionDate: session, asOf, observedAt} = snapshot
        return {...structuredClone(row), source, url, coverage, sessionDate: session, asOf, observedAt, ageMs: cutoff - Date.parse(asOf),
            status: stale(snapshot, cutoff) ? 'stale' : 'ok', evidenceId: rowId(snapshot, row)}
    }

    function sourcesAt(cutoff, symbols) {
        const history = sourceHistory(cutoff)
        const selected = unique([...knownSources, ...history.keys()])
            .filter(source => !scopes.has(source) || symbols.some(symbol => scopes.get(source).includes(symbol)))
        return selected.map(source => {
            const series = history.get(source)
            const latest = series?.at(-1)
            if (!latest) return {source, url: null, status: 'unknown', coverage: 'Brak obserwacji do momentu odcięcia.',
                asOf: null, observedAt: null, ageMs: null, rows: []}
            const {url, coverage, asOf, asOfKind, methodology, timing, observedAt, frequency, sessionDate,
                positionDate, publishedAt, datasetModifiedAt, error} = latest
            const observed = {source, url, coverage, methodology, timing, frequency, sessionDate, asOfKind,
                observedAt, checkedAt: latest.pollAt}
            if (!validSource(latest, latest.pollAt, cutoff)) return {...observed, status: 'unknown',
                reason: error ?? 'Brak potwierdzonej dostępności danych za ten okres.', sessionDate: null, asOf: null, ageMs: null, rows: []}

            const previous = latest.rows.some(row => row.fundSymbol) && previousSession(sessionDate)
            const baseline = previous && series.findLast(row => row.sessionDate === previous && validSource(row, row.pollAt, cutoff))
            const rows = latest.rows.filter(row => symbols.includes(row.symbol) || source === cftc).map(row => {
                const evidenceId = rowId(latest, row)
                if (!row.fundSymbol) return {...row, evidenceId}
                const prior = baseline?.rows.find(match => match.fundSymbol === row.fundSymbol && match.symbol === row.symbol)
                const priorEvidence = prior ? {evidenceId: rowId(baseline, prior), url: baseline.url,
                    asOf: baseline.asOf, observedAt: baseline.observedAt} : null
                return {...row, evidenceId, fundFlow: fundFlow(row, prior, sessionDate, priorEvidence)}
            })
            const report = {asOf, publishedAt, ageMs: cutoff - Date.parse(asOf), status: stale(latest, cutoff) ? 'stale' : 'ok', rows}
            if (source === cftc) return {...observed, ...report, positionDate,
                datasetModifiedAt: Date.parse(datasetModifiedAt) <= Date.parse(observedAt) ? datasetModifiedAt : null}
            return {...observed, ...report, missingSymbols: symbols.filter(symbol => !rows.some(row => row.symbol === symbol))}
        })
    }

    function socialAt(cutoff, symbols) {
        const day = localDay(cutoff)
        const all = polls('x', cutoff)
        const last = all.at(-1)
        const through = last ? Date.parse(last.through) : NaN
        const open = regularOpen(day)
        const premarket = through <= open
        const from = premarket ? open - beforeOpenMs : open
        const closing = premarket ? open : closeSession(day)
        const covered = last?.covered ?? []
        const timed = last?.timed ?? []
        const coverage = {description: 'Próbka ostatnich publicznie dostępnych wpisów z czterech kont X. Wymagany dokładny czas publikacji. Wpisy z linkiem do innego posta X oraz powtórzenia identyfikatora, tekstu lub linku pomijamy. Liczymy unikalnych autorów na ticker. Deklaracje są nieweryfikowalne.',
            watched: watchHandles.slice(), covered: covered.slice(), timed: timed.slice(), errors: (last?.errors ?? []).slice()}
        const end = Math.min(through, closing)
        const ageMs = last ? cutoff - through : null
        const ready = isSession(day) && end > from && timed.length > 0
        const status = !ready ? 'unknown' : ageMs > xFreshMs ? 'stale' : 'ok'
        if (status !== 'ok') return {status, coverage, ageMs, observedAt: last?.observedAt ?? null, window: null,
            bySymbol: Object.fromEntries(symbols.map(symbol => [symbol,
                {authors: null, byStatement: null, posts: [], baseline: {status: 'unknown', sessions: 0}}]))}

        const postById = id => read('x-post-' + id + '.json')
        const availableInWindow = (poll, start, deadline) => Date.parse(poll.through) > start && Date.parse(poll.observedAt) <= deadline
        const current = postList(all.filter(poll => availableInWindow(poll, from, cutoff)), postById, symbols, from, end, timed)
        const history = []
        let prior = day
        const elapsed = end - from
        const captureLag = Date.parse(last.observedAt) - end
        for (let i = 0; i < baselineLookback; i++) {
            prior = previousSession(prior)
            if (!prior) break
            const priorOpen = regularOpen(prior)
            const start = premarket ? priorOpen - beforeOpenMs : priorOpen
            const target = start + elapsed
            if (target > (premarket ? priorOpen : closeSession(prior))) continue
            const deadline = target + captureLag
            const earlier = all.filter(poll => availableInWindow(poll, start, deadline) && (!premarket || Date.parse(poll.through) <= priorOpen))
            const match = earlier.at(-1)
            if (!match || Date.parse(match.through) < target - equivalentWindowMs ||
                match.timed.join(',') !== timed.join(',') || match.covered.join(',') !== covered.join(',')) continue
            const to = Math.min(target, Date.parse(match.through))
            history.push({sessionDate: prior, through: iso(to), observedAt: match.observedAt,
                symbols: postList(earlier, postById, symbols, start, to, timed)})
        }
        const bySymbol = Object.fromEntries(symbols.map(symbol => {
            const {authors} = current[symbol]
            const samples = history.map(row => {
                const {authors, posts} = row.symbols[symbol]
                const firstByAuthor = new Map()
                for (const post of posts) if (!firstByAuthor.has(post.author)) firstByAuthor.set(post.author, post)
                return {sessionDate: row.sessionDate, through: row.through, observedAt: row.observedAt, authors,
                    posts: [...firstByAuthor.values()].map(({author, url, evidenceId}) => ({author, url, evidenceId}))}
            })
            const mean = samples.length >= baselineMinSessions ? samples.reduce((sum, row) => sum + row.authors, 0) / samples.length : null
            const baseline = {status: mean === null ? 'insufficient_history' : 'ok', sessions: samples.length,
                samples, meanAuthors: mean, deltaAuthors: mean === null ? null : authors - mean}
            return [symbol, {...current[symbol], baseline}]
        }))
        return {status, coverage, ageMs, observedAt: last.observedAt,
            window: {sessionDate: day, phase: premarket ? 'premarket' : 'regular', from: iso(from), to: iso(end),
                maxBaselineWindowDifferenceMs: equivalentWindowMs}, bySymbol}
    }

    function contextAt(cutoff, symbols, mode = 'dane') {
        if (!['dane', 'reakcje'].includes(mode)) return null
        cutoff = requireTime(cutoff)
        const selected = unique((typeof symbols === 'string' ? [symbols] : symbols ?? []).filter(symbol => allowedSymbols.has(symbol)))
        const sources = sourcesAt(cutoff, selected)
        const social = socialAt(cutoff, selected)
        return structuredClone({mode, cutoff: iso(cutoff), observations: {sources, social, limits: observationLimits},
            evidenceIds: evidenceIdsOf(sources, social), ...(mode === 'reakcje' ? {hypotheses: scenarioQuestions} : {})})
    }

    return {recordSources, recordSocial, contextAt, observationAt}
}
