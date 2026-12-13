import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { arenaEvaluate, arenaView, loadState, readLedger } from './arena.mjs'
import { withArenaMutation } from './detal-arena.mjs'
import { nyDate, regularOpen } from './sesje.mjs'

const filename = 'intraday-detal-ocena.mjs'
const retailIds = new Set(['detal-dane', 'detal-reakcje'])
const minute = 60_000
const afterClose = 20 * minute
const readJson = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
const validDay = day => /^\d{4}-\d{2}-\d{2}$/.test(day ?? '') && Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day

function readResult(root) {
    const file = join(root, 'arena', 'wyniki.json')
    try { return readJson(file) }
    catch (error) { if (error.code === 'ENOENT') return null; throw error }
}

function activeFor(state, day) {
    const active = Object.values(state.versions).filter(row => row.status === 'aktywny' && row.compareFrom <= day)
    return active.some(row => retailIds.has(row.id)) ? active : []
}

function alreadyClosed(result, state, day, active) {
    if (!result || result.mainId !== state.main.id || !Number.isFinite(Date.parse(result.at))) return false
    if (active.length) return active.every(({ id }) => {
        const stored = result.challengers?.[id]
        return stored?.through >= day && stored.coverage?.ready === true
    })
    return result.outcomes?.length > 0 && Object.entries(result.challengers ?? {}).some(([id, row]) =>
        retailIds.has(id) && row.through >= day)
}

// The standard judge keeps the compared main's results when it promotes a challenger.
// The stable root panel must show the new main using that winner's matching result.
export function arenaPanelView(root) {
    const view = arenaView(root)
    if (!view) return null
    let report
    try { report = readResult(root) } catch { return view }
    if (!report || report.at !== view.updatedAt || report.mainId !== view.main.id) return view
    const promoted = report.outcomes?.some(row => row.outcome === 'awans' && row.id === view.main.id)
    const main = promoted ? report.challengers?.[view.main.id]?.challenger : report.main
    return { ...view, main: main ? { id: view.main.id, returnPct: main.returnPct ?? null,
        vsSmhPp: main.vsSmhPp ?? null, placebo: main.placebo?.percentile ?? null, drawdownPp: main.drawdownPp ?? null } : view.main,
        rows: view.rows.filter(row => row.id !== view.main.id).map(row => ({ ...row,
            drawdownPp: report.challengers?.[row.id]?.challenger?.drawdownPp ?? null })) }
}

async function publishRootPanel(root, pause) {
    const { locked, path, renderPanel } = await import('./papier.mjs')
    if (resolve(path('.')) !== resolve(root)) throw new Error('Ocenę Areny uruchom z katalogu głównego.')
    const market = join(root, 'rynek.json'), panel = join(root, 'panel.html')
    for (let attempt = 0; ; attempt++) {
        try {
            return await locked(() => {
                if (existsSync(market)) return renderPanel()
                if (!existsSync(panel)) throw new Error('Brak danych rynku do odświeżenia panelu Areny.')
                const embedded = readFileSync(panel, 'utf8').match(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/)?.[1]
                if (!embedded) throw new Error('Brak danych w zapisanym panelu Areny.')
                return renderPanel(JSON.parse(embedded))
            })
        } catch (error) {
            if (error.code !== 'EEXIST' || attempt >= 14) throw error
            await pause(2000)
        }
    }
}

function scheduleState(day, now, calendar) {
    const date = nyDate.format(now)
    if (!calendar.openDay(day) || +now < calendar.closeSession(day)) return 'not-closed'
    if (date !== day && calendar.openDay(date) && +now >= calendar.reviewStart(date) && +now < calendar.closeSession(date)) return 'review-active'
    return null
}

function inspectBooks(root, state, active, day, now, calendar) {
    const ledgers = [state.main, ...Object.values(state.versions).filter(row => row.status === 'aktywny')].map(row => ({
        row, days: readLedger(resolve(root, row.folder)).daily,
    }))
    if (ledgers.some(({ days }) => days.some(entry => validDay(entry.day) && calendar.closeSession(entry.day) > +now))) return 'open-ledger'
    const relevant = new Set([state.main.id, ...active.map(row => row.id)])
    const closed = ledgers.filter(({ row, days }) => relevant.has(row.id) && days.some(entry => entry.day === day && Number.isFinite(entry.equity))).length
    if (closed < active.length + 1 && +now < calendar.closeSession(day) + afterClose) return 'waiting'
    return closed > 0 ? null : 'missing-ledgers'
}

export async function assessClosedRetailSession(root, day, { clock = Date.now, pause = sleep, calendar, fetcher,
    publish = () => publishRootPanel(root, pause) } = {}) {
    if (!validDay(day)) return { status: 'invalid-day' }
    calendar ??= await import('./portfel-intraday.mjs')
    for (;;) {
        try {
            const result = await withArenaMutation(root, async directory => {
                const now = new Date(clock()), blocked = scheduleState(day, now, calendar)
                if (blocked) return { status: blocked }
                const state = loadState(directory), active = activeFor(state, day)
                if (alreadyClosed(readResult(directory), state, day, active)) return { status: 'already-assessed' }
                if (!active.length) return { status: 'no-active-retail' }
                const books = inspectBooks(directory, state, active, day, now, calendar)
                if (books) return { status: books }
                const report = await arenaEvaluate(directory, { now, fetcher })
                return { status: 'assessed', report }
            })
            if (result.status === 'waiting') {
                await pause(15_000)
                continue
            }
            if (result.status === 'assessed' || result.status === 'already-assessed') await publish()
            return result
        } catch (error) {
            if (error.code === 'ARENA_BUSY') return { status: 'busy' }
            throw error
        }
    }
}

function log(root, day, message) {
    try { appendFileSync(join(root, 'arena', 'detal-ocena.log'), new Date().toISOString() + ' ' + day + ' · ' + message + '\n') }
    catch { /* reporting must not interrupt the runner */ }
}

export function startRetailAssessment(root, day) {
    if (!validDay(day) || Date.now() < regularOpen(day) || !existsSync(join(root, 'arena', 'stan.json'))) return false
    try {
        const state = loadState(root)
        if (!activeFor(state, day).length && !alreadyClosed(readResult(root), state, day, [])) return false
        const processRunner = spawn(process.execPath, [join(root, filename), day],
            { cwd: root, detached: true, windowsHide: true, stdio: 'ignore' })
        processRunner.on('error', error => log(root, day, error.message))
        processRunner.unref()
        return true
    } catch (error) {
        log(root, day, error.message)
        return false
    }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
    const root = dirname(fileURLToPath(import.meta.url)), day = process.argv[2]
    assessClosedRetailSession(root, day).then(({ status }) => {
        if (status === 'missing-ledgers') log(root, day, 'Brak zamkniętych ksiąg do oceny.')
        if (status === 'open-ledger') log(root, day, 'Ocena odłożona, bo księga zawiera wynik dla trwającej sesji.')
    }).catch(error => {
        log(root, day, error.message)
        process.exitCode = 1
    })
}
