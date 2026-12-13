import { existsSync } from 'node:fs'
import { json, path, save } from './papier.mjs'
import { logExternal } from './zdarzenia.mjs'

const file = 'opcje-x.json'
const flowHandle = 'thenewmoney_app'
const commentaryHandle = 'jtsla4'
const symbolPattern = /^[A-Z][A-Z0-9.]{0,9}$/
const alertPattern = /^\$(?<total>[\d,]+(?:\.\d{1,2})?)\s+of\s+\$(?<symbol>[A-Z][A-Z0-9.]{0,9})\s+\$(?<strike>[\d,]+(?:\.\d{1,3})?)\s+(?<kind>calls?|puts?)\s+were\s+(?:just\s+)?(?<side>purchased|bought|sold)\s+at\s+\$(?<quote>[\d,]+(?:\.\d{1,4})?)\s+per\s+contract\.?\s+Expiring\s+(?<expiry>[A-Za-z]+\s+\d{1,2},\s+\d{4})\.?(?:\s+https:\/\/t\.co\/\w+)?$/i

function expiration(date) {
    const [month, day, year] = date.trim().split(/\s+/)
    const iso = new Date(month + ' ' + day + ' ' + year + ' UTC')
    if (!Number.isFinite(+iso) || iso.getUTCDate() !== Number.parseInt(day, 10)) return null
    return iso.toISOString().slice(0, 10)
}

function optionObservation(post) {
    const { handle, id, url, text, tags, via, publishedAt, publishedDate } = post
    const source = { handle, id, url, text, via, publishedAt, publishedDate }
    if (handle === commentaryHandle && tags.length && /\b(puts?|calls?|options?|flow)\b/i.test(text)) {
        return { ...source, type: 'komentarz', symbols: tags, mentionsBladeMap: /@blademapai\b/i.test(text) }
    }
    if (handle !== flowHandle) return null
    const fields = alertPattern.exec(text.trim())?.groups
    if (!fields) return null
    const [totalPremium, strike, premiumQuote] = [fields.total, fields.strike, fields.quote]
        .map(value => Number(value.replaceAll(',', '')))
    const expires = expiration(fields.expiry)
    if (!expires || ![totalPremium, strike, premiumQuote].every(value => Number.isFinite(value) && value > 0)) {
        return null
    }

    const assumedMultiplier = 100
    const premiumPerContract = Math.round(premiumQuote * assumedMultiplier * 100) / 100
    const count = Math.round(totalPremium / premiumPerContract)
    const decimals = fields.quote.split('.')[1] ?? ''
    const quoteError = 0.5 * 10 ** -decimals.length * assumedMultiplier
    const cashError = Math.abs(totalPremium - count * premiumPerContract)
    const estimatedContracts = count > 0 && cashError <= count * quoteError + 0.51 ? count : null
    const symbol = fields.symbol.toUpperCase()
    const kind = /^call/i.test(fields.kind) ? 'CALL' : 'PUT'
    const side = fields.side.toLowerCase() === 'sold' ? 'sprzedaż' : 'kupno'
    return { ...source, type: 'alert', symbols: [symbol], kind, side, expires, strike, totalPremium,
        premiumQuote, assumedMultiplier, premiumPerContract, estimatedContracts,
        breakEven: side === 'kupno' ? Math.round((strike + (kind === 'CALL' ? premiumQuote : -premiumQuote)) * 10000) / 10000 : null }
}

function optionLog() {
    return existsSync(path(file)) ? json(path(file)) : []
}

function recordOptionObservations(observations) {
    const log = optionLog()
    const existing = new Set(log.map(row => row.id))
    const recordedAt = new Date().toISOString()
    const additions = observations.filter(row => {
        if (!row || existing.has(row.id)) return false
        existing.add(row.id)
        return true
    }).map(row => ({ ...row, recordedAt }))
    if (additions.length) save(file, JSON.stringify([...log, ...additions], null, 2) + '\n')
    if (additions.length) logExternal('x', additions)
    return additions.length
}

function snapshotObservations(social) {
    return (social?.accounts ?? []).flatMap(account => account.posts.map(post => post.optionObservation).filter(Boolean))
}

function recentOptions(symbol = null, limit = 100) {
    const observed = optionLog().filter(row => !symbol || row.symbols.includes(symbol))
    return observed.sort((left, right) => (right.publishedAt ?? right.recordedAt)
        .localeCompare(left.publishedAt ?? left.recordedAt) || right.id.localeCompare(left.id)).slice(0, limit)
}

const number = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 4 })
function optionSummary(row) {
    if (row.type === 'komentarz') {
        return 'Interpretacja autora' + (row.mentionsBladeMap ? ' · wzmianka o BladeMap' : '')
    }
    const money = value => number.format(value) + ' USD'
    return [row.symbols[0], row.kind + ' ' + money(row.strike), row.expires, 'zgłoszone ' + row.side,
        money(row.totalPremium) + ' premii', money(row.premiumPerContract) + '/kontrakt przy ×100',
        row.estimatedContracts === null ? 'liczba kontraktów nieustalona' : 'szac. ' + row.estimatedContracts + ' kontr.',
        'odczyt z X'].join(' · ')
}

function optionsCommand(args) {
    const asJson = args.includes('--json')
    const values = args.filter(value => value !== '--json')
    const option = values.indexOf('--limit')
    const limit = option < 0 ? 30 : Number(values.splice(option, 2)[1])
    const symbol = values[0]?.toUpperCase() ?? null
    if (values.length > 1 || (symbol && !symbolPattern.test(symbol)) ||
        !Number.isInteger(limit) || limit < 1 || limit > 1000) {
        throw new Error('Składnia: papier opcje [ticker] [--limit 1–1000] [--json]')
    }
    const rows = recentOptions(symbol, limit)
    if (asJson) console.log(JSON.stringify(rows, null, 2))
    else if (!rows.length) console.log('Brak zapisanych obserwacji opcyjnych.')
    else for (const row of rows) {
        console.log(optionSummary(row))
        console.log((row.publishedAt ?? row.publishedDate ?? 'Czas publikacji niedostępny') + ' · ' + row.url)
    }
}

export { optionObservation, optionSummary, recordOptionObservations, snapshotObservations, recentOptions, optionsCommand }
