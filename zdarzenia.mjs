// Dziennik zdarzeń: dopisywany zapis tego, co system zrobił i zobaczył (jeden plik na dzień UTC, linia = zdarzenie JSON).
// Moduł nie importuje nic z papier.mjs (unika cyklu); katalog wyznacza z położenia tego pliku.
// Żaden błąd zapisu nie przerywa polecenia: jest łapany, a na stderr trafia jedna linia ostrzeżenia.
import { appendFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const directory = fileURLToPath(new URL('dziennik-zdarzen/', import.meta.url))
const filePattern = /^\d{4}-\d{2}-\d{2}\.jsonl$/
const datePattern = /^\d{4}-\d{2}-\d{2}$/
const maxText = 1000
const maxLine = 20_000
const reserved = new Set(['at', 'run', 'type'])

let run = null
let command = null
let startedMs = null
let warned = false

function warn(error) {
    if (warned) return
    warned = true
    try {
        process.stderr.write('Ostrzeżenie: dziennik zdarzeń niedostępny (' + errorText(error) + '). Polecenie działa dalej.\n')
    } catch { /* nic więcej nie da się zrobić */ }
}

// Komunikat bez adresów i bez treści polecenia curl (mogłyby zawierać parametry zapytania).
function errorText(error) {
    const stderr = typeof error?.stderr === 'string' ? error.stderr.split(/\r?\n/).find(line => line.trim()) : null
    let message = stderr ?? (typeof error?.message === 'string' ? error.message : String(error ?? ''))
    if (!stderr && /^Command failed/.test(message)) {
        message = 'curl zakończył się błędem (kod ' + (error.code ?? '?') + (error.killed ? ', przekroczono czas' : '') + ')'
    }
    message = message.split(/\r?\n/)[0].replace(/https?:\/\/\S+/g, '[adres]').trim()
    return message.length > 200 ? message.slice(0, 200) + '…' : message
}

function newRunId(date = new Date()) {
    return date.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z') + '-' + randomBytes(3).toString('hex')
}

function currentRun() {
    run ??= newRunId()
    return run
}

function clip(key, value) {
    if (value instanceof Error) return errorText(value)
    if (typeof value === 'string' && value.length > maxText) return value.slice(0, maxText) + '…[ucięto ' + (value.length - maxText) + ']'
    return value
}

function logEvent(type, fields = {}, when = new Date()) {
    try {
        const extra = {}
        for (const [key, value] of Object.entries(fields ?? {})) extra[reserved.has(key) ? 'pole_' + key : key] = value
        const at = when.toISOString()
        let line = JSON.stringify({ at, run: currentRun(), type, ...extra }, clip)
        if (line.length > maxLine) line = JSON.stringify({ at, run: currentRun(), type, ucieto: true, rozmiar: line.length })
        mkdirSync(directory, { recursive: true })
        appendFileSync(directory + at.slice(0, 10) + '.jsonl', line + '\n', 'utf8')
        return true
    } catch (error) {
        warn(error)
        return false
    }
}

// Uruchamia krok pomocniczy (np. zapis archiwum) tak, by jego błąd nie przerwał polecenia.
function safely(label, task) {
    try {
        return task()
    } catch (error) {
        warn(new Error(label + ': ' + errorText(error)))
        return undefined
    }
}

function startRun(name, args = []) {
    run = newRunId()
    command = name
    startedMs = Date.now()
    logEvent('uruchomienie', { command: name, args: args.map(arg => String(arg).slice(0, 200)) })
    return run
}

function endRun(status, extra = {}) {
    logEvent('koniec', { status, ms: startedMs === null ? null : Date.now() - startedMs, ...extra })
}

// ---------- źródła ----------

function sourceOf(url) {
    let parsed
    try { parsed = new URL(url) } catch { return { name: 'nieznane', host: null, path: null, symbol: null } }
    const host = parsed.hostname.toLowerCase()
    const path = parsed.pathname
    const decode = value => { try { return decodeURIComponent(value) } catch { return value } }
    let name = host
    let symbol = null
    if (/^query[12]\.finance\.yahoo\.com$/.test(host)) {
        if (path.startsWith('/v8/finance/chart/')) { name = 'yahoo_chart'; symbol = decode(path.split('/')[4] ?? '') }
        else if (path.startsWith('/v1/finance/search')) { name = 'yahoo_news'; symbol = parsed.searchParams.get('q') }
        else name = 'yahoo'
    } else if (host === 'finance.yahoo.com') {
        name = path.includes('/analysis') ? 'yahoo_estimates' : 'yahoo_finance'
        symbol = decode(path.match(/^\/quote\/([^/]+)/)?.[1] ?? '') || null
    } else if (host === 'cdn.cboe.com' || host === 'www.cboe.com') {
        name = 'cboe'
        symbol = path.match(/\/([A-Z0-9]+)_History\.csv$/)?.[1] ?? null
    } else if (host.endsWith('cnn.io') || host.endsWith('fgscore.com')) name = 'fear_greed'
    else if (host.endsWith('sec.gov')) name = 'sec'
    else if (host.endsWith('polymarket.com')) name = 'polymarket'
    else if (host.endsWith('youtube.com') || host === 'youtu.be') name = 'youtube'
    else if (host.endsWith('substack.com')) name = 'substack'
    else if (host.endsWith('hyperliquid.xyz')) name = 'hyperliquid'
    else if (host === 'x.com' || host.endsWith('twitter.com') || host === 'teapawt.org') name = 'x'
    return { name, host, path, symbol }
}

function logSource(fields) {
    return logEvent('zrodlo', Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null && value !== undefined)))
}

// Opakowuje asynchroniczne żądanie: loguje wynik i czas, błąd przekazuje dalej bez zmian.
async function trackSource(fields, task) {
    const started = Date.now()
    try {
        const value = await task()
        logSource({ ...fields, ok: true, ms: Date.now() - started })
        return value
    } catch (error) {
        logSource({ ...fields, ok: false, ms: Date.now() - started, error: errorText(error) })
        throw error
    }
}

// Wpisy z zewnętrznych źródeł (X, Substack): jedno zdarzenie na konto.
function logExternal(source, rows) {
    const byHandle = new Map()
    for (const row of rows ?? []) {
        const handle = row?.handle ?? 'nieznane'
        const entry = byHandle.get(handle) ?? { added: 0, revisions: 0 }
        if (row?.revisionOf) entry.revisions++
        else entry.added++
        byHandle.set(handle, entry)
    }
    for (const [handle, entry] of byHandle) logEvent('wpisy_zewnetrzne', { source, handle, ...entry })
}

// ---------- odczyt ----------

function readEvents({ from, to, type, symbol, run: runId, limit } = {}) {
    const events = []
    let skipped = 0
    let names = []
    try {
        names = readdirSync(directory).filter(name => filePattern.test(name)).sort()
    } catch { /* brak katalogu = brak zdarzeń */ }
    for (const name of names) {
        const day = name.slice(0, 10)
        if ((from && day < from) || (to && day > to)) continue
        let text
        try { text = readFileSync(directory + name, 'utf8') } catch { skipped++; continue }
        for (const line of text.split('\n')) {
            if (!line.trim()) continue
            let event
            try { event = JSON.parse(line) } catch { skipped++; continue }
            if (!event || typeof event !== 'object' || typeof event.at !== 'string' || typeof event.type !== 'string') { skipped++; continue }
            if (type && event.type !== type) continue
            if (runId && event.run !== runId) continue
            if (symbol && event.symbol !== symbol && !(Array.isArray(event.symbols) && event.symbols.includes(symbol))) continue
            events.push(event)
        }
    }
    const result = Number.isInteger(limit) && limit > 0 ? events.slice(-limit) : events
    Object.defineProperty(result, 'skipped', { value: skipped, enumerable: false })
    return result
}

function workdays(from, to) {
    const days = []
    for (let t = Date.parse(from + 'T12:00:00Z'); t <= Date.parse(to + 'T12:00:00Z'); t += 86_400_000) {
        const date = new Date(t)
        if (date.getUTCDay() !== 0 && date.getUTCDay() !== 6) days.push(date.toISOString().slice(0, 10))
    }
    return days
}

// Podsumowanie nie liczy poleceń `zdarzenia` (same czytają dziennik, nie są działaniem systemu).
function summarizeEvents(events, { from = null, to = null } = {}) {
    const own = new Set(events.filter(event => event.type === 'uruchomienie' && event.command === 'zdarzenia').map(event => event.run))
    const used = events.filter(event => !own.has(event.run))
    const byType = {}
    const sources = {}
    const panelDays = new Set()
    for (const event of used) {
        byType[event.type] = (byType[event.type] ?? 0) + 1
        if (event.type === 'zrodlo') {
            const row = sources[event.name ?? 'nieznane'] ??= { total: 0, failed: 0 }
            row.total++
            if (event.ok === false) row.failed++
        }
        if (event.type === 'uruchomienie' && event.command === 'panel') panelDays.add(event.at.slice(0, 10))
    }
    for (const row of Object.values(sources)) row.failedPercent = Math.round(1000 * row.failed / row.total) / 10
    const days = used.map(event => event.at.slice(0, 10)).sort()
    const first = from && datePattern.test(from) ? from : days[0]
    const last = to && datePattern.test(to) ? to : days.at(-1)
    const missing = first && last && first <= last ? workdays(first, last).filter(day => !panelDays.has(day)) : []
    const ended = used.filter(event => event.type === 'koniec')
    return {
        events: used.length, byType, runs: byType.uruchomienie ?? 0, finished: ended.length,
        failedRuns: ended.filter(event => event.status === 'blad').length, errorEvents: byType.blad ?? 0,
        sources, range: first && last ? { from: first, to: last } : null, workdaysWithoutPanel: missing,
    }
}

// ---------- zdarzenia prób: porównanie poprzedniego i nowego wyniku simulateTrials ----------

const symbolOf = row => row.symbol ?? 'MU'
const keyOf = row => symbolOf(row) + '/' + row.date
const skipPhases = new Set(['nakladanie', 'limit_ekspozycji'])

// Czysta funkcja: zwraca listę { type, fields } dla tego, co w `next` jest nowe wobec `prev`.
// prev === null (brak poprzedniego stanu) oznacza, że nowe jest wszystko, co istnieje.
function trialEvents(prev, next) {
    if (!next) return []
    const events = []
    const prevRows = new Map((prev?.opportunities ?? []).map(row => [keyOf(row), row]))
    const rows = [...(next.opportunities ?? [])].sort((a, b) => a.date.localeCompare(b.date) || symbolOf(a).localeCompare(symbolOf(b)))

    const fresh = rows.filter(row => !prevRows.has(keyOf(row)))
    const dates = [...new Set(fresh.map(row => row.date))]
    for (const date of dates) {
        const group = fresh.filter(row => row.date === date)
        events.push({ type: 'obserwacje', fields: { date, count: group.length, signals: group.filter(row => row.signal).length } })
        for (const row of group.filter(item => item.signal)) {
            events.push({ type: 'sygnal', fields: { symbol: symbolOf(row), date, direction: row.direction ?? null, close: row.close, priorHigh: row.priorHigh,
                priorLow: row.priorLow ?? null,
                sectorChange: row.sectorChange, beta63: row.beta63 ?? null } })
        }
    }
    for (const row of rows) {
        const before = prevRows.get(keyOf(row))
        const a = row.assessment
        if (a && !before?.assessment) {
            events.push({ type: 'ocena', fields: { symbol: symbolOf(row), date: row.date, author: 'ai', model: a.model ?? null,
                outcome: a.outcome, action: a.action ?? null, pPositive: a.pPositive, reason: a.reason, sources: a.sources,
                snapshot: a.snapshot ?? null, assessedAt: a.at } })
        }
    }
    for (const row of rows) {
        const before = prevRows.get(keyOf(row))
        if (row.entry && !before?.entry) {
            events.push({ type: 'wejscie', fields: { symbol: symbolOf(row), date: row.date, day: row.entry.day, direction: row.direction ?? null, actions: row.actions ?? null, stock: row.entry.stock,
                smh: row.entry.smh, budget: row.entry.budget, researchBudget: row.entry.researchBudget,
                filter: row.filter ?? null,
                referenceOnly: row.referenceOnly ?? false } })
        }
        if (skipPhases.has(row.phase) && !skipPhases.has(before?.phase)) {
            events.push({ type: 'pominiecie', fields: { symbol: symbolOf(row), date: row.date, phase: row.phase } })
        }
    }
    for (const row of rows) {
        const before = prevRows.get(keyOf(row))
        if (row.phase === 'zamkniete' && before?.phase !== 'zamkniete') {
            events.push({ type: 'rozliczenie', fields: { symbol: symbolOf(row), date: row.date, exitDay: row.exit?.day ?? null,
                direction: row.direction ?? null, agentReturns: row.agentReturns ?? null,
                stockNet: row.excess?.stockNet ?? null, smhNet: row.excess?.smhNet ?? null, betaAdjusted: row.excess?.betaAdjusted ?? null,
                filter: row.filter ?? null,
                spansEarnings: row.spansEarnings ?? null,
                stockDividends: row.exit?.stockDividends ?? null, smhDividends: row.exit?.smhDividends ?? null } })
        }
    }
    const revisionKey = row => [symbolOf(row), row.date, row.field, row.current].join('|')
    const knownRevisions = new Set((prev?.revisions?.list ?? []).map(revisionKey))
    for (const row of next.revisions?.list ?? []) {
        if (knownRevisions.has(revisionKey(row))) continue
        knownRevisions.add(revisionKey(row))
        events.push({ type: 'rewizja', fields: { symbol: symbolOf(row), date: row.date, field: row.field, frozen: row.frozen,
            current: row.current, ratio: row.ratio } })
    }
    const prevForecasts = new Map((prev?.forecasts ?? []).map(row => [row.id, row]))
    const forecasts = [...(next.forecasts ?? [])].sort((a, b) => String(a.at).localeCompare(String(b.at)))
    for (const row of forecasts) {
        if (!prevForecasts.has(row.id)) {
            const { actual, error, consensusError, withinRange, at, ...rest } = row
            events.push({ type: 'prognoza', fields: { ...rest, createdAt: at } })
        }
    }
    for (const row of forecasts) {
        if (row.actual && !prevForecasts.get(row.id)?.actual) {
            events.push({ type: 'wynik_prognozy', fields: { forecastId: row.id, symbol: row.symbol, value: row.actual.value,
                error: row.error, consensusError: row.consensusError, withinRange: row.withinRange } })
        }
    }
    events.push({ type: 'stan_prob', fields: { progress: next.progress ?? null,
        variants: (next.variants ?? []).map(({ id, equity, change, drawdown, trades, completed }) => ({ id, equity, change, drawdown, trades, completed })),
        waitingFor: next.waitingFor ?? null, gaps: next.gaps ?? null } })
    const verdict = next.progress?.evaluation?.verdict ?? null
    if (verdict && verdict !== (prev?.progress?.evaluation?.verdict ?? null)) {
        events.push({ type: 'werdykt', fields: { ...next.progress.evaluation } })
    }
    return events
}

export { startRun, endRun, logEvent, readEvents, summarizeEvents, trialEvents, sourceOf, logSource, trackSource, logExternal,
    errorText, safely, currentRun, directory as logDirectory }
