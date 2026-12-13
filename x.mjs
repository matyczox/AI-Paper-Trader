import { existsSync } from 'node:fs'
import { download, json, locked, path, save } from './papier.mjs'
import { optionObservation, optionSummary, recordOptionObservations, snapshotObservations } from './opcje.mjs'

const watchFile = 'x-obserwowane.json'
const handlePattern = /^[a-z0-9_]{1,15}$/i
const idPattern = /^[1-9][0-9]{14,21}$/
const allowedHosts = new Set(['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com', 'mobile.twitter.com'])

function parseTarget(input) {
    const value = String(input ?? '').trim()
    if (handlePattern.test(value.replace(/^@/, ''))) {
        return { handle: value.replace(/^@/, '').toLowerCase(), id: null }
    }
    let url
    try { url = new URL(value) } catch { throw new Error('Podaj @konto albo link do profilu lub wpisu na X.') }
    if (url.protocol !== 'https:' || !allowedHosts.has(url.hostname) || url.username || url.password || url.port) {
        throw new Error('Podaj publiczny adres HTTPS na X lub Twitterze.')
    }
    const fields = url.pathname.split('/').filter(Boolean)
    const [name, section, id, media, index] = fields
    if (!handlePattern.test(name ?? '')) throw new Error('Nieprawidłowa nazwa konta X.')
    if (fields.length === 1) return { handle: name.toLowerCase(), id: null }
    if (!['status', 'statuses'].includes(section) || !idPattern.test(id ?? '') ||
        (fields.length !== 3 && !(fields.length === 5 && ['photo','video'].includes(media) && /^[1-9]\d*$/.test(index)))) {
        throw new Error('Oczekiwano adresu profilu albo /konto/status/ID.')
    }
    return { handle: name.toLowerCase(), id }
}

function profileLink(handle) { return 'https://x.com/' + handle }
function postLink(handle, id) { return profileLink(handle) + '/status/' + id }

function watchlist() {
    if (!existsSync(path(watchFile))) return []
    const value = json(path(watchFile))
    if (!Array.isArray(value) || value.some(row => !handlePattern.test(row.handle))) {
        throw new Error('Nieprawidłowy plik obserwowanych kont X.')
    }
    return value
}

const entities = { amp:'&', lt:'<', gt:'>', quot:'"', apos:"'", nbsp:' ', mdash:'—', ndash:'–', hellip:'…' }

function decode(text) {
    return String(text ?? '').replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, key) => {
        if (key[0] !== '#') return entities[key.toLowerCase()] ?? whole
        const hex = key[1]?.toLowerCase() === 'x'
        const code = Number.parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10)
        return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole
    })
}

function field(markup, name) {
    for (const [tag] of markup.matchAll(/<meta\b[^>]*>/gi)) {
        const attrs = Object.fromEntries([...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
            .map(([,key,dq,sq]) => [key.toLowerCase(),decode(dq ?? sq)]))
        if (attrs.property === name || attrs.name === name) return attrs.content ?? null
    }
    return null
}

function plainHtml(fragment) {
    return decode(fragment.replace(/<br\s*\/?>/gi,'\n').replace(/<[^>]*>/g,'')).trim()
}

function mediaLink(input) {
    if (!input) return null
    try {
        const url = new URL(input)
        return url.protocol === 'https:' && url.hostname === 'pbs.twimg.com' &&
            url.pathname.startsWith('/media/') ? url.href : null
    } catch { return null }
}

function topicTags(text) {
    const named = [...text.matchAll(/\$([a-z][a-z0-9.]{0,9})\b/gi)].map(([,symbol]) => symbol.toUpperCase())
    const common = [...text.matchAll(/\b(SMH|SOX[LSX]|NVDA|NBIS|SNDK|MSFT|QQQ|AVGO|MRVL|INTC|CRWV|AMD|HBM|NAND)\b/g)]
        .map(([,symbol]) => symbol)
    if (/\bMicron\b/i.test(text)) named.push('MU')
    return [...new Set([...named,...common])]
}

function validCanonical(input, handle, id = null) {
    if (!input) return false
    try {
        const target = parseTarget(input)
        return target.handle === handle && target.id === id
    } catch { return false }
}

function postRecord({ handle, id, text, mediaUrl, hasMedia, publishedAt, publishedDate, via }) {
    const post = { handle, id, url: postLink(handle,id), text, mediaUrl, hasMedia,
        publishedAt, publishedDate, via, tags: topicTags(text), kind: 'wpis autora' }
    const observation = optionObservation(post)
    return observation ? { ...post, optionObservation: observation } : post
}

async function originalPost(handle, id, now) {
    const href = postLink(handle,id)
    const page = await download(href, { timeout: 7, maxBuffer: 4_000_000 })
    if (field(page,'og:type') !== 'article' ||
        !validCanonical(field(page,'og:url'),handle,id) ||
        !validCanonical(field(page,'article:author'),handle)) {
        throw new Error('X nie udostępnił publicznych metadanych tej publikacji.')
    }
    const published = new Date(field(page,'article:published_time') ?? '')
    const text = field(page,'og:description')?.trim() ?? ''
    const mediaUrl = mediaLink(field(page,'og:image'))
    if (+published > +now) {
        const error = new Error('Wpis pojawił się po momencie rozpoczęcia odczytu.')
        error.code = 'NEWER_THAN_SNAPSHOT'
        throw error
    }
    if (!Number.isFinite(+published) || (!text && !mediaUrl)) {
        throw new Error('Brak weryfikowalnego czasu lub treści w X.')
    }
    return postRecord({ handle,id,text,mediaUrl,hasMedia:Boolean(mediaUrl),publishedAt:published.toISOString(),
        publishedDate: null, via:'X' })
}

async function embeddedPost(handle, id) {
    const href = postLink(handle,id)
    const endpoint = 'https://publish.twitter.com/oembed?' + new URLSearchParams({url:href,omit_script:'true'})
    const entry = JSON.parse(await download(endpoint, { timeout: 7 }))
    if (!validCanonical(entry.author_url,handle) || !validCanonical(entry.url,handle,id)) {
        throw new Error('X oEmbed nie potwierdził autora ani adresu.')
    }
    const contents = entry.html?.match(/<p\b[^>]*>([\s\S]*?)<\/p>/i)?.[1]
    const text = plainHtml(contents ?? '')
    const dateLabel = entry.html?.match(/>([A-Za-z]+ \d{1,2}, \d{4})<\/a>/)?.[1]
    if (!text && !/pic\.twitter\.com\//i.test(contents ?? '')) throw new Error('Brak treści w oEmbed.')
    return postRecord({ handle,id,text,mediaUrl:null, hasMedia:/pic\.twitter\.com\//i.test(contents ?? ''),
        publishedAt:null,publishedDate:dateLabel ?? null,via:'X oEmbed' })
}

async function readPost(handle, id, now) {
    try { return await originalPost(handle,id,now) }
    catch (error) {
        if (error.code === 'NEWER_THAN_SNAPSHOT') throw error
        return embeddedPost(handle,id)
    }
}

function postIds(page, handle) {
    return [...page.matchAll(new RegExp('/' + handle + '/status/([0-9]{15,22})(?![0-9])', 'gi'))]
        .map(match => match[1]).filter(id => idPattern.test(id))
}

async function profileIds(handle) {
    const profile = await download(profileLink(handle), { timeout: 7 })
    const ids = postIds(profile,handle)
    if (!ids.length) throw new Error('Profil nie udostępnił listy wpisów.')
    return ids
}

async function feedIds(handle) {
    const address = 'https://teapawt.org/' + handle + '/rss'
    const xml = await download(address, { timeout: 7 })
    return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)].flatMap(([,body]) => {
        if (body.match(/<dc:creator>@([^<]+)<\/dc:creator>/i)?.[1]?.toLowerCase() !== handle) return []
        const id = body.match(/<guid\b[^>]*>(\d+)<\/guid>/i)?.[1]
        return idPattern.test(id ?? '') && postIds(body,handle).includes(id) ? [id] : []
    })
}

function compareIds(a,b) {
    return a.length === b.length ? b.localeCompare(a,'en') : b.length - a.length
}

async function readAccount(handle, now, limit) {
    // Public feeds discover URLs. Every displayed post is confirmed through X or X oEmbed.
    const sources = await Promise.allSettled([profileIds(handle),feedIds(handle)])
    const candidates = [...new Set(sources.flatMap(source => source.status === 'fulfilled' ? source.value : []))]
        .sort(compareIds).slice(0,limit+2)
    if (!candidates.length) throw new Error('Publiczny profil i odczyt RSS nie udostępniły wpisów.')
    const rows = await Promise.allSettled(candidates.slice(0,limit).map(id => readPost(handle,id,now)))
    let posts = rows.flatMap(row => row.status === 'fulfilled' ? [row.value] : [])
    if (posts.length < limit) {
        const backup = await Promise.allSettled(candidates.slice(limit).map(id => readPost(handle,id,now)))
        posts = posts.concat(backup.flatMap(row => row.status === 'fulfilled' ? [row.value] : [])).slice(0,limit)
    }
    if (!posts.length) throw new Error('Adresy wpisów znalezione. X chwilowo nie udostępnia ich publicznej treści.')
    return { handle, profile:profileLink(handle), posts, candidates:candidates.length,
        indexes:sources.flatMap((source,i)=>source.status==='fulfilled'&&source.value.length ? [i ? 'publiczny RSS Teapawt' : 'profil X'] : []) }
}

async function readAccounts(handles, now, limit) {
    const accounts = [], errors = {}
    for (let offset=0; offset<handles.length; offset+=3) {
        const group = handles.slice(offset,offset+3)
        const rows = await Promise.allSettled(group.map(handle=>readAccount(handle,now,limit ?? (handle === 'thenewmoney_app' ? 12 : 5))))
        for (const [i,result] of rows.entries()) {
            if (result.status === 'fulfilled') accounts.push(result.value)
            else errors[group[i]]=result.reason.message
        }
    }
    return { at:now.toISOString(), handles, accounts, errors }
}

async function watchX(now, limit) {
    try { return await readAccounts(watchlist().map(item=>item.handle),now,limit) }
    catch (error) { return { at:now.toISOString(),handles:[],accounts:[],errors:{lista:error.message} } }
}

const warsaw = new Intl.DateTimeFormat('pl-PL', {
    dateStyle:'short', timeStyle:'short', timeZone:'Europe/Warsaw',
})

function printFeed(snapshot, count = Infinity) {
    if (!snapshot.handles.length) console.log('Lista obserwowanych kont X jest pusta.')
    for (const account of snapshot.accounts) {
        console.log('@' + account.handle + ' · ' + account.profile)
        for (const post of account.posts.slice(0,count)) {
            const when = post.publishedAt ? warsaw.format(new Date(post.publishedAt)) : post.publishedDate ?? 'Data niedostępna'
            console.log(when + ' · ' + post.via +
                (post.tags.length ? ' · ' + post.tags.join(', ') : '') + (post.hasMedia ? ' · załącznik' : ''))
            console.log(post.text || 'Wpis z załącznikiem.')
            if (post.optionObservation) console.log(optionSummary(post.optionObservation))
            console.log(post.url)
        }
    }
    for (const [name, issue] of Object.entries(snapshot.errors)) console.log('@' + name + ' · ' + issue)
}

async function xCommand(args) {
    const [command, ...tail] = args
    const jsonMode = tail.includes('--json')
    const values = tail.filter(value => value !== '--json')
    if (command === 'x-lista') {
        if (values.length) throw new Error('Składnia: papier x-lista [--json]')
        const items = watchlist()
        if (jsonMode) console.log(JSON.stringify(items,null,2))
        else if (items.length) for (const item of items) console.log('@' + item.handle + ' · ' + profileLink(item.handle))
        else console.log('Lista obserwowanych kont X jest pusta.')
        return
    }
    if (command === 'x-obserwuj') {
        if (values.length !== 1) throw new Error('Składnia: papier x-obserwuj @konto')
        const { handle,id } = parseTarget(values[0])
        if (id) throw new Error('Podaj nazwę konta lub adres profilu.')
        await locked(() => {
            const items = watchlist()
            if (!items.some(row => row.handle === handle)) {
                save(watchFile,JSON.stringify([...items,{handle,addedAt:new Date().toISOString()}],null,2)+'\n')
            }
        })
        console.log('Na lokalnej liście X jest @' + handle)
        return
    }
    const persist = values.includes('--zapisz')
    if (persist) values.splice(values.indexOf('--zapisz'), 1)
    let limit
    const option = values.indexOf('--limit')
    if (option >= 0) {
        limit = Number(values[option+1])
        if (!Number.isInteger(limit) || limit < 1 || limit > 12) throw new Error('Limit wpisów to 1–12.')
        values.splice(option,2)
    }
    if (values.length > 1 || values[0]?.startsWith('--')) throw new Error('Składnia: papier x [@konto albo URL] [--limit N] [--zapisz] [--json]')
    const target = values[0] ? parseTarget(values[0]) : null
    const now = new Date()
    if (target?.id) {
        const post = await readPost(target.handle,target.id,now)
        if (persist) {
            if (!post.optionObservation) throw new Error('Ten wpis nie pasuje do obsługiwanych obserwacji opcyjnych.')
            await locked(() => recordOptionObservations([post.optionObservation]))
        }
        if (jsonMode) console.log(JSON.stringify(post,null,2))
        else printFeed({handles:[target.handle],accounts:[{handle:target.handle,profile:profileLink(target.handle),posts:[post]}],errors:{}})
        return
    }
    const result = target ? await readAccounts([target.handle],now,limit) : await watchX(now,limit)
    if (persist) await locked(() => recordOptionObservations(snapshotObservations(result)))
    if (jsonMode) console.log(JSON.stringify(result,null,2))
    else printFeed(result)
    if (Object.keys(result.errors).length && !result.accounts.length) process.exitCode = 1
}

export { watchX, xCommand, parseTarget, printFeed }
