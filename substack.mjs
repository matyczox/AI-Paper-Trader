import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { download, json, locked, path, save, tickers as baseTickers } from './papier.mjs'
import { logExternal } from './zdarzenia.mjs'

// Czytnik publicznych wpisów Substacka z dowodem czasu pobrania i wykrywaniem edycji.
// Jedno żądanie RSS na kanał na wywołanie. Nie pobiera stron pojedynczych wpisów, nie loguje się,
// nie obchodzi paywalla. Treść kanału jest traktowana wyłącznie jako dane.

const watchFile = 'substack-obserwowane.json'
const storeFile = 'substack-wpisy.json'
const handlePattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/
const reservedHosts = new Set(['www', 'substack', 'open', 'support', 'on', 'api', 'cdn'])
const textLimit = 20_000
const sentenceLimit = 300
const feedAddress = handle => 'https://' + handle + '.substack.com/feed'
const profileLink = handle => 'https://' + handle + '.substack.com'

// ---------- obserwowane ----------

function parseTarget(input) {
    const value = String(input ?? '').trim()
    if (handlePattern.test(value.toLowerCase()) && !reservedHosts.has(value.toLowerCase())) {
        return { handle: value.toLowerCase(), slug: null }
    }
    let url
    try { url = new URL(value) } catch { throw new Error('Podaj nazwę publikacji albo link https://nazwa.substack.com.') }
    const labels = url.hostname.toLowerCase().split('.')
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        labels.length !== 3 || labels[1] !== 'substack' || labels[2] !== 'com' ||
        !handlePattern.test(labels[0]) || reservedHosts.has(labels[0])) {
        throw new Error('Podaj publiczny adres HTTPS postaci https://nazwa.substack.com (domeny własne nie są obsługiwane).')
    }
    const fields = url.pathname.split('/').filter(Boolean)
    if (!fields.length || (fields.length === 1 && fields[0] === 'feed')) return { handle: labels[0], slug: null }
    if (fields.length === 2 && fields[0] === 'p' && /^[\w-]{1,200}$/.test(fields[1])) return { handle: labels[0], slug: fields[1] }
    throw new Error('Oczekiwano adresu publikacji albo /p/tytul-wpisu.')
}

function watchlist() {
    if (!existsSync(path(watchFile))) return []
    const value = json(path(watchFile))
    if (!Array.isArray(value) || value.some(row => !row || !handlePattern.test(String(row.handle ?? '')))) {
        throw new Error('Nieprawidłowy plik obserwowanych publikacji Substack.')
    }
    return value
}

// ---------- parser XML (odporny, bez zależności) ----------

const namedEntities = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '—', ndash: '–', hellip: '…',
    rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', copy: '©', reg: '®', trade: '™', euro: '€', pound: '£',
    bull: '•', middot: '·', laquo: '«', raquo: '»', deg: '°', times: '×',
}

function decode(text) {
    return String(text ?? '').replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z][a-z0-9]*);/gi, (whole, key) => {
        if (key[0] !== '#') return namedEntities[key.toLowerCase()] ?? whole
        const hex = key[1]?.toLowerCase() === 'x'
        const code = Number.parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10)
        return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole
    })
}

// Tokenizer bez rekurencji: CDATA bierze dosłownie, komentarze/PI/DOCTYPE pomija, tekst dekoduje encje.
function parseXml(source) {
    const s = String(source ?? '').replace(/^﻿/, '')
    const root = { name: '#root', parts: [], children: [] }
    const stack = [root]
    const tag = /<([^\s/>!?][^\s/>]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/y
    let i = 0
    while (i < s.length) {
        const top = stack.at(-1)
        if (s[i] !== '<') {
            const j = s.indexOf('<', i)
            const end = j < 0 ? s.length : j
            top.parts.push(decode(s.slice(i, end)))
            i = end
        } else if (s.startsWith('<![CDATA[', i)) {
            const j = s.indexOf(']]>', i + 9)
            top.parts.push(s.slice(i + 9, j < 0 ? s.length : j))
            i = j < 0 ? s.length : j + 3
        } else if (s.startsWith('<!--', i)) {
            const j = s.indexOf('-->', i + 4)
            i = j < 0 ? s.length : j + 3
        } else if (s.startsWith('<?', i) || s.startsWith('<!', i)) {
            const j = s.indexOf('>', i)
            i = j < 0 ? s.length : j + 1
        } else if (s.startsWith('</', i)) {
            const j = s.indexOf('>', i)
            const name = s.slice(i + 2, j < 0 ? s.length : j).trim().toLowerCase()
            const at = stack.findLastIndex(node => node.name === name)
            if (at > 0) stack.length = at
            i = j < 0 ? s.length : j + 1
        } else {
            tag.lastIndex = i
            const m = tag.exec(s)
            if (!m) { top.parts.push('<'); i += 1; continue }
            const node = { name: m[1].toLowerCase(), parts: [], children: [] }
            top.children.push(node)
            if (!/\/\s*$/.test(m[2])) stack.push(node)
            i += m[0].length
        }
    }
    return root
}

const textOf = node => node.parts.join('')
const child = (node, name) => node.children.find(item => item.name === name)

function findAll(node, name) {
    const found = [], todo = [node]
    while (todo.length) {
        const current = todo.pop()
        if (current.name === name) found.push(current)
        for (let k = current.children.length - 1; k >= 0; k--) todo.push(current.children[k])
    }
    return found
}

// ---------- HTML -> czysty tekst ----------

function htmlToText(html) {
    const h = String(html ?? '')
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<(script|style|svg|button|noscript|iframe|form)\b[\s\S]*?<\/\1\s*>/gi, '')
        .replace(/<img\b[^>]*>/gi, '')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<hr\b[^>]*>/gi, '\n\n')
        .replace(/<li\b[^>]*>/gi, '- ')
        .replace(/<\/(p|h[1-6]|blockquote|ul|ol|pre|figure|table)\s*>/gi, '\n\n')
        .replace(/<\/(div|li|tr|section|figcaption)\s*>/gi, '\n')
        .replace(/<\/?[a-z][^>]*>/gi, '')
    return decode(h).replace(/[ ​‌‍﻿]/g, ch => ch === ' ' ? ' ' : '')
        .split('\n').map(line => line.replace(/[ \t]+/g, ' ').trim()).join('\n')
        .replace(/\n{3,}/g, '\n\n').trim()
}

// ---------- wpisy z kanału ----------

const readMoreTail = /<p\b[^>]*>\s*<a\b[^>]*>\s*(?:Read more|Continue reading|Read the full post)\s*<\/a>\s*<\/p>\s*$/i
const paywallPhrase = /(subscribe to (?:continue|keep) reading|this post is for (?:paid )?subscribers|upgrade to paid to|continue reading with a paid|paid subscribers (?:can|only))[^]{0,80}$/i

/**
 * Heurystyka paywalla (sprawdzona na kanałach halaltrader i wheelieinvestor):
 * 1) brak content:encoded -> płatny (w kanale jest tylko opis);
 * 2) treść kończy się akapitem z samym odnośnikiem "Read more" — tak Substack ucina wpisy płatne
 *    w RSS (wpisy wolne mają pełną treść i takiego zakończenia nie mają); akapit jest usuwany z tekstu;
 * 3) w ostatnich ~400 znakach tekstu stoi wezwanie do subskrypcji w stylu "subscribe to continue reading".
 * Sam przycisk "Subscribe now" na końcu NIE jest uznawany za paywall (stoi też w wolnych wpisach),
 * a sama krótkość treści nie jest używana (krótkie wolne wpisy by się myliły).
 */
function postFromItem(item, handle, fetchedAt) {
    const link = textOf(child(item, 'link') ?? { parts: [] }).trim()
    const guid = textOf(child(item, 'guid') ?? { parts: [] }).trim()
    const id = guid || link
    if (!id) return null
    const encoded = child(item, 'content:encoded')
    const description = child(item, 'description')
    let html = encoded ? textOf(encoded) : textOf(description ?? { parts: [] })
    let paywalled = !encoded
    if (encoded && readMoreTail.test(html.trimEnd())) {
        paywalled = true
        html = html.trimEnd().replace(readMoreTail, '')
    }
    const full = htmlToText(html)
    if (!paywalled && paywallPhrase.test(full.slice(-400))) paywalled = true
    const published = new Date(textOf(child(item, 'pubdate') ?? { parts: [] }).trim())
    return {
        id, handle,
        author: htmlToText(textOf(child(item, 'dc:creator') ?? { parts: [] })) || null,
        title: htmlToText(textOf(child(item, 'title') ?? { parts: [] })),
        url: link || id,
        publishedAt: Number.isFinite(+published) ? published.toISOString() : null,
        fetchedAt, paywalled, audience: null, source: 'rss', updatedAt: null,
        text: full.slice(0, textLimit),
        sha256: createHash('sha256').update(full, 'utf8').digest('hex'),
        claims: extractClaims(full),
    }
}

function parseFeed(xml, { handle = '', fetchedAt = new Date().toISOString() } = {}) {
    const tree = parseXml(xml)
    const rss = child(tree, 'rss')
    const channel = rss && child(rss, 'channel')
    if (!channel) throw new Error('Odpowiedź nie jest kanałem RSS.')
    const posts = channel.children.filter(node => node.name === 'item')
        .map(item => postFromItem(item, handle, fetchedAt)).filter(Boolean)
        .sort((a, b) => (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''))
    return { title: htmlToText(textOf(child(channel, 'title') ?? { parts: [] })) || handle, posts }
}

// ---------- claims ----------

const extraTickers = ['SOXX', 'IGV', 'XLV', 'RSP', 'TSM', 'GOOGL', 'AMZN', 'ORCL', 'CRWV', 'VIX']
const knownTickers = new Set([...baseTickers, ...extraTickers])

const downWords = /\b(?:lower|retest(?:s|ed|ing)?|breakdown|break(?:s|ing)? down|broke down|short(?:s|ing|ed)?(?!-?\s*term)|bearish|drops?|dropp(?:ed|ing)|down|downside|falls?|falling|fell|declin\w+|sell-?off|rejection|weak(?:ness)?)\b/gi
const upWords = /\b(?:higher|bounce[sd]?|bouncing|reclaim\w*|breakout|break(?:s|ing)? out|broke out|long(?!-?\s*(?:term|time|run|way|enough|ago))|longs|bullish|rall(?:y|ies|ied|ying)|upside|surges?|surged|rip(?:s|ped|ping)?|rises?|rising|rose|climb\w*)\b/gi

const months = '(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)'
const maskers = [
    /\b\d{4}-\d{2}-\d{2}\b/g,
    /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g,
    new RegExp('\\b' + months + '\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+\\d{4})?\\b', 'gi'),
    new RegExp('\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?' + months + '\\b(?:,?\\s+\\d{4})?', 'gi'),
    /\b(?:S&P ?500|Nasdaq[- ]?100|Russell ?2000)\b/gi,
    /\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?/gi,
]

function numbersIn(sentence) {
    let masked = sentence
    for (const pattern of maskers) masked = masked.replace(pattern, whole => ' '.repeat(whole.length))
    const out = []
    for (const m of masked.matchAll(/(\$)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?/g)) {
        const start = m.index
        const prev = masked[start - 1] ?? ''
        const rest = masked.slice(start + m[0].length)
        const dollar = Boolean(m[1]), decimal = Boolean(m[3])
        const value = Number(m[2].replaceAll(',', '') + (m[3] ?? ''))
        if (!Number.isFinite(value)) continue
        if (/[A-Za-z_]/.test(prev) || (prev === '.' && /\d/.test(masked[start - 2] ?? ''))) continue
        if (!dollar && !decimal && !m[2].includes(',') && Number.isInteger(value) && value >= 2024 && value <= 2030) continue
        if (!dollar && !decimal && value <= 9) continue
        if (/^\s*(?:%|percent\b|pct\b|bps\b|basis points?\b)/i.test(rest) || /^\s*-\s*\d+(?:\.\d+)?\s*%/.test(rest)) continue
        if (/^\s*-?\s*(?:day|week|month|year|hour|minute|min|session|candle|bar)s?\b/i.test(rest)) continue
        if (/^\s*(?:EMA|SMA|MA|DMA|WMA|VWAP)\b/i.test(rest)) continue
        if (/^\s*(?:x\b|times\b|billion\b|million\b|trillion\b|bn\b|mn\b)/i.test(rest) || /^[BMKT]\b/.test(rest)) continue
        if (/^(?:st|nd|rd|th)\b/.test(rest)) continue
        out.push(value)
    }
    return out
}

function directionIn(sentence) {
    const down = sentence.match(downWords) !== null
    const up = sentence.match(upWords) !== null
    return down === up ? null : down ? 'down' : 'up'
}

function tickersIn(sentence) {
    const found = new Map()
    for (const m of sentence.matchAll(/(?<![\w$])\$([A-Za-z]{1,6})(?![A-Za-z0-9])/g)) {
        const symbol = m[1].toUpperCase()
        if (!found.has(symbol)) found.set(symbol, m.index)
    }
    for (const m of sentence.matchAll(/\b[A-Z]{2,5}\b/g)) {
        if (knownTickers.has(m[0]) && !found.has(m[0])) found.set(m[0], m.index)
    }
    return new Map([...found].sort((a, b) => a[1] - b[1]))
}

const abbreviation = /(?:\b(?:[A-Za-z]|U\.S|U\.K|e\.g|i\.e|vs|etc|approx|Mr|Mrs|Dr|No|Inc|Corp|Co|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec))\.$/

function sentencesOf(paragraph) {
    const out = []
    let start = 0
    for (const m of paragraph.matchAll(/[.!?…]+["'”’)\]]*\s+/g)) {
        const end = m.index + m[0].trimEnd().length
        const next = paragraph[m.index + m[0].length] ?? ''
        if (/^[a-z]/.test(next)) continue
        if (m[0].startsWith('.') && !m[0].startsWith('..') && abbreviation.test(paragraph.slice(start, m.index + 1))) continue
        out.push(paragraph.slice(start, end).trim())
        start = m.index + m[0].length
    }
    if (start < paragraph.length) out.push(paragraph.slice(start).trim())
    return out.filter(Boolean)
}

function clip(sentence, at) {
    if (sentence.length <= sentenceLimit) return sentence
    const from = Math.max(0, Math.min(at - 100, sentence.length - sentenceLimit))
    return sentence.slice(from, from + sentenceLimit).trim()
}

/**
 * Deterministyczna podpowiedź dla człowieka, nie ocena prognozy. Zdanie z tickerem i liczbą albo
 * słowem kierunkowym daje claim. Zdanie bez tickera dziedziczy ticker z poprzedniego zdania w tym
 * samym akapicie (do 2 zdań wstecz, tylko gdy tamto miało dokładnie jeden ticker) albo z krótkiego
 * akapitu-nagłówka z jednym tickerem; takie claimy mają viaContext: true.
 */
function extractClaims(text) {
    const claims = []
    let context = null
    for (const paragraph of String(text ?? '').split(/\n+/)) {
        if (context && !context.heading) context = null
        const heading = paragraph.length <= 40 && tickersIn(paragraph).size === 1 &&
            numbersIn(paragraph).length === 0 && directionIn(paragraph) === null
        if (heading) { context = { ticker: [...tickersIn(paragraph).keys()][0], left: 4, heading: true }; continue }
        for (const sentence of sentencesOf(paragraph)) {
            const own = tickersIn(sentence)
            const numbers = numbersIn(sentence)
            const direction = directionIn(sentence)
            if (own.size) {
                if (numbers.length || direction) {
                    for (const [ticker, at] of own) claims.push({ ticker, sentence: clip(sentence, at), numbers, direction })
                }
                context = own.size === 1 ? { ticker: [...own.keys()][0], left: 2, heading: false } : null
            } else if (context && context.left > 0) {
                if (numbers.length || direction) {
                    claims.push({ ticker: context.ticker, sentence: clip(sentence, 0), numbers, direction, viaContext: true })
                }
                context.left--
            }
        }
    }
    return claims
}

// ---------- pobieranie ----------

async function fetchFeed(handle, fetchedAt) {
    return parseFeed(await download(feedAddress(handle), { timeout: 12 }), { handle, fetchedAt })
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const recentDays = 7

/**
 * Publiczne API Substacka (sprawdzone na żywo): /api/v1/archive zwraca { posts, nextCursor } z polem audience
 * ("only_paid" / "everyone"), ale body_html jest tam null, a truncated_body_text to tylko zajawka.
 * Tekst zawsze pochodzi więc z RSS (to samo źródło przy każdym pobraniu, więc sha256 nie zależy od API),
 * a API dokłada wiarygodną flagę audience. Błąd API nie przerywa odczytu: zostaje heurystyka z RSS.
 */
async function addAudience(handle, posts) {
    const answer = JSON.parse(await download(profileLink(handle) + '/api/v1/archive?sort=new&limit=20', { timeout: 12 }))
    const bySlug = new Map((Array.isArray(answer?.posts) ? answer.posts : [])
        .filter(entry => typeof entry?.slug === 'string' && typeof entry?.audience === 'string')
        .map(entry => [entry.slug, entry.audience]))
    for (const post of posts) {
        const audience = bySlug.get(post.url.split('/').filter(Boolean).at(-1))
        if (audience) { post.audience = audience; post.paywalled = audience !== 'everyone' }
    }
}

// updated_at jest tylko w /api/v1/posts/<slug>: jedno żądanie na wpis z ostatnich 7 dni, z przerwą 300 ms, kolejno.
async function addUpdatedAt(handle, posts, now) {
    for (const post of posts) {
        if (!post.publishedAt || +now - Date.parse(post.publishedAt) > recentDays * 86_400_000) continue
        const slug = post.url.split('/').filter(Boolean).at(-1)
        if (!/^[\w-]{1,200}$/.test(slug)) continue
        await pause(300)
        try {
            const entry = JSON.parse(await download(profileLink(handle) + '/api/v1/posts/' + slug, { timeout: 12 }))
            const updated = new Date(entry?.updated_at ?? '')
            if (entry?.slug === slug && Number.isFinite(+updated)) post.updatedAt = updated.toISOString()
        } catch { /* brak updatedAt nie jest błędem odczytu */ }
    }
}

async function readAccounts(handles, now, limit, slug = null, withUpdatedAt = false) {
    const at = now.toISOString(), accounts = [], errors = {}
    for (const handle of handles) {   // kanał RSS + jedno żądanie archive na publikację, kolejno
        try {
            const feed = await fetchFeed(handle, at)
            let posts = feed.posts
            if (slug) {
                posts = posts.filter(post => post.url.split('/').filter(Boolean).at(-1) === slug)
                if (!posts.length) throw new Error('Tego wpisu nie ma wśród ostatnich pozycji kanału RSS.')
            }
            posts = posts.slice(0, limit)
            try { await pause(300); await addAudience(handle, posts) } catch { /* zostaje heurystyka RSS */ }
            if (withUpdatedAt) await addUpdatedAt(handle, posts, now)
            accounts.push({ handle, profile: profileLink(handle), feed: feedAddress(handle), title: feed.title, posts })
        } catch (error) { errors[handle] = error.message }
    }
    return { at, handles, accounts, errors }
}

async function watchSubstack(now = new Date(), limit = 5, withUpdatedAt = false) {
    try { return await readAccounts(watchlist().map(item => item.handle), now, limit, null, withUpdatedAt) }
    catch (error) { return { at: now.toISOString(), handles: [], accounts: [], errors: { lista: error.message } } }
}

// ---------- trwałość (tylko dopisywanie) ----------

function readStore() {
    if (!existsSync(path(storeFile))) return []
    const value = json(path(storeFile))
    if (!Array.isArray(value)) throw new Error('Nieprawidłowy plik zapisanych wpisów Substack.')
    return value
}

const isPrefix = (shorter, longer) => shorter.length < longer.length && longer.startsWith(shorter.trimEnd())

/** Czysta funkcja: porównuje świeże wpisy z zapisanymi, zwraca rekordy do dopisania i listę zmian. */
function applyPosts(stored, posts) {
    const latest = new Map()
    for (const record of stored) latest.set(record.id, record)
    const added = [], changes = []
    for (const post of posts) {
        const prior = latest.get(post.id)
        if (!prior) {
            added.push(post); latest.set(post.id, post)
            changes.push({ kind: 'nowy', id: post.id, handle: post.handle, title: post.title })
            continue
        }
        // Zmiana updatedAt liczy się tylko, gdy znamy obie wartości (pierwsze zobaczenie updatedAt nie jest zmianą).
        const metadataChange = Boolean(prior.updatedAt && post.updatedAt && prior.updatedAt !== post.updatedAt)
        if (prior.sha256 === post.sha256 && Boolean(prior.paywalled) === post.paywalled && !metadataChange) {
            changes.push({ kind: 'bez zmian', id: post.id, handle: post.handle, title: post.title })
            continue
        }
        const flagChanged = Boolean(prior.paywalled) !== post.paywalled
        const related = prior.sha256 !== post.sha256 &&
            (isPrefix(prior.text, post.text) || isPrefix(post.text, prior.text))
        const contentEdit = prior.sha256 !== post.sha256 && !related
        const visibilityChange = flagChanged || related
        const record = { ...post, revisionOf: post.id, previousSha256: prior.sha256,
            previousFetchedAt: prior.fetchedAt, visibilityChange, contentEdit, metadataChange }
        added.push(record); latest.set(post.id, record)
        changes.push({ kind: contentEdit ? 'edycja' : visibilityChange ? 'widoczność' : 'metadane', id: post.id,
            handle: post.handle, title: post.title, url: post.url, previousFetchedAt: prior.fetchedAt,
            previousSha256: prior.sha256, visibilityChange, contentEdit, metadataChange,
            previousUpdatedAt: prior.updatedAt ?? null, updatedAt: post.updatedAt ?? null })
    }
    return { added, changes }
}

async function recordSubstack(snapshot) {
    const posts = snapshot.accounts.flatMap(account => account.posts)
    return locked(() => {
        const stored = readStore()
        const result = applyPosts(stored, posts)
        if (result.added.length) save(storeFile, JSON.stringify([...stored, ...result.added], null, 2) + '\n')
        if (result.added.length) logExternal('substack', result.added)
        return result
    })
}

// ---------- wypisywanie ----------

const warsaw = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Warsaw' })
const directionLabel = { up: 'w górę', down: 'w dół' }
const when = iso => iso ? warsaw.format(new Date(iso)) : 'data niedostępna'

function printFeed(snapshot) {
    if (!snapshot.handles.length) console.log('Lista obserwowanych publikacji Substack jest pusta.')
    for (const account of snapshot.accounts) {
        console.log(account.handle + ' · ' + account.profile)
        if (!account.posts.length) console.log('Kanał nie zawiera wpisów.')
        for (const post of account.posts) {
            console.log(when(post.publishedAt) + ' · ' + post.title + (post.paywalled ? ' [płatny]' : ''))
            console.log(post.url)
            for (const claim of post.claims) {
                console.log('  ' + claim.ticker + ' · ' + (directionLabel[claim.direction] ?? '—') + ' · ' +
                    (claim.numbers.length ? claim.numbers.join(', ') : '—') + ' · ' + claim.sentence +
                    (claim.viaContext ? ' (z kontekstu)' : ''))
            }
        }
    }
    for (const [name, issue] of Object.entries(snapshot.errors)) console.log(name + ' · ' + issue)
}

function printChanges(changes) {
    const count = kind => changes.filter(change => change.kind === kind).length
    for (const change of changes) {
        if (change.kind === 'edycja') {
            console.log('UWAGA: autor edytował wpis po publikacji: ' + change.title + ' (' + change.handle + ')')
            console.log('  Poprzednie pobranie: ' + when(change.previousFetchedAt) + ', sha256 ' + change.previousSha256.slice(0, 12) +
                '. Nowa wersja dopisana, stara pozostaje w pliku.' + (change.visibilityChange ? ' Zmieniła się też widoczność wpisu.' : ''))
        } else if (change.kind === 'widoczność') {
            console.log('Uwaga: zmieniła się tylko widoczność wpisu (płatny/długość widocznej części): ' + change.title +
                ' · poprzednie pobranie: ' + when(change.previousFetchedAt))
        }
    }
    for (const change of changes.filter(item => item.kind === 'metadane')) {
        console.log('Uwaga: zmienił się znacznik updated_at przy tej samej treści: ' + change.title +
            ' (' + when(change.previousUpdatedAt) + ' → ' + when(change.updatedAt) + ')')
    }
    console.log('Zapis: ' + count('nowy') + ' nowych, ' + count('edycja') + ' edycji, ' + count('widoczność') +
        ' zmian widoczności, ' + count('metadane') + ' zmian metadanych, ' + count('bez zmian') + ' bez zmian.')
}

// ---------- polecenia ----------

async function substackCommand(command, args = []) {
    const jsonMode = args.includes('--json')
    const values = args.filter(value => value !== '--json')
    if (command === 'substack-lista') {
        if (values.length) throw new Error('Składnia: papier substack-lista [--json]')
        const items = watchlist()
        if (jsonMode) console.log(JSON.stringify(items, null, 2))
        else if (items.length) for (const item of items) console.log(item.handle + ' · ' + profileLink(item.handle))
        else console.log('Lista obserwowanych publikacji Substack jest pusta.')
        return
    }
    if (command === 'substack-obserwuj') {
        if (values.length !== 1) throw new Error('Składnia: papier substack-obserwuj nazwa|URL')
        const { handle, slug } = parseTarget(values[0])
        if (slug) throw new Error('Podaj nazwę publikacji lub jej adres, bez adresu wpisu.')
        const feed = await fetchFeed(handle, new Date().toISOString())   // walidacja: kanał musi odpowiadać
        await locked(() => {
            const items = watchlist()
            if (!items.some(row => row.handle === handle)) {
                save(watchFile, JSON.stringify([...items, { handle, url: profileLink(handle), addedAt: new Date().toISOString() }], null, 2) + '\n')
            }
        })
        console.log('Na lokalnej liście Substack jest ' + handle + ' (' + feed.title + ', ' + feed.posts.length + ' wpisów w kanale).')
        return
    }
    if (command !== 'substack') throw new Error('Nieznane polecenie Substack: ' + command)
    const persist = values.includes('--zapisz')
    if (persist) values.splice(values.indexOf('--zapisz'), 1)
    let limit
    const option = values.indexOf('--limit')
    if (option >= 0) {
        limit = Number(values[option + 1])
        if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Error('Limit wpisów to 1–20.')
        values.splice(option, 2)
    }
    if (values.length > 1 || values[0]?.startsWith('--')) {
        throw new Error('Składnia: papier substack [nazwa albo URL] [--limit 1–20] [--zapisz] [--json]')
    }
    // Zapis bez --limit obejmuje cały kanał (to nadal jedno żądanie), żeby nic nie umknęło między odczytami.
    const effective = limit ?? (persist ? 20 : 5)
    const target = values[0] ? parseTarget(values[0]) : null
    const now = new Date()
    const result = target ? await readAccounts([target.handle], now, effective, target.slug, persist)
        : await watchSubstack(now, effective, persist)
    let saved = null
    if (persist) saved = await recordSubstack(result)
    if (jsonMode) console.log(JSON.stringify(saved ? { ...result, zapis: saved.changes } : result, null, 2))
    else {
        printFeed(result)
        if (saved) printChanges(saved.changes)
    }
    if (Object.keys(result.errors).length && !result.accounts.length) process.exitCode = 1
}

export { watchSubstack, substackCommand, parseTarget, parseFeed, extractClaims, htmlToText, applyPosts, recordSubstack, printFeed,
    parseXml, child, textOf }
