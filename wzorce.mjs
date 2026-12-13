// Wyszukiwarka wzorców: bierze regułę zapisaną jako JSON (rodzina reguł w pliku badania), sprawdza ją na historii
// dziennych świec i orzeka "przeżyła" albo "odpada" według stałego protokołu (obiekt `protocol`).
// AI proponuje reguły, ten kod je odsiewa. Rejestr (wzorce-rejestr.jsonl) liczy każdą sprawdzoną regułę dokładnie raz.
//
// Konwencje zgodne z resztą systemu: koszt 0,10% za stronę, short z pożyczką 3% rocznie (kierunek.mjs),
// nadwyżka = zwrot netto spółki − beta63 × zwrot netto SMH w tym samym oknie i kierunku (badanie.mjs),
// placebo i bootstrap blokowy po kwartałach z stałym ziarnem.
// Placebo zależy od typu reguły (protokół v2): z warunkami = losowe dni z tym samym kierunkiem; kierunkowa bez warunków =
// te same dni z przetasowanymi kierunkami; stały kierunek bez warunków = placebo nie dotyczy, liczy się dolna granica bootstrapu.
import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { borrowFraction, directionalReturn } from './kierunek.mjs'
import { nyDate, regularClose, regularOpen } from './sesje.mjs'
import { trialSymbols } from './proby.mjs'

export const protocol = Object.freeze({
    version: 'v2',              // v2: placebo zależne od typu reguły (losowe dni / tasowanie kierunków / bootstrap dla stałego kierunku)
    dataFrom: '2005-01-01',
    discovery: Object.freeze({ label: 'odkrycie', from: '2005-01-01', to: '2019-12-31' }),
    check: Object.freeze({ label: 'sprawdzenie', from: '2020-01-01', to: '9999-12-31' }),
    subperiods: Object.freeze([
        Object.freeze({ label: '2005–2013', from: '2005-01-01', to: '2013-12-31' }),
        Object.freeze({ label: '2014–2019', from: '2014-01-01', to: '2019-12-31' }),
        Object.freeze({ label: '2020–2023', from: '2020-01-01', to: '2023-12-31' }),
        Object.freeze({ label: '2024+', from: '2024-01-01', to: '9999-12-31' }),
    ]),
    fee: 0.001,                 // jak `cost` w papier.mjs (0,10% za stronę)
    betaSessions: 63,
    smaSessions: 200,
    maxSessionsAfter: 20,
    placeboDraws: 5000,
    placeboSeed: 147,
    shuffleDraws: 5000,         // tasowania kierunków (reguły kierunkowe bez warunków)
    shuffleSeed: 147,
    bootstrapDraws: 4000,
    bootstrapSeed: 171,
    discoveryAlpha: 0.05,       // próg placebo w odkryciu: 100 × (1 − alfa / liczba reguł w badaniu)
    checkPlaceboPercentile: 90,
    minPositiveSubperiods: 3,
})

export const caveat = 'Modele AI proponujące reguły znają historię do swojej daty odcięcia wiedzy, więc okres sprawdzenia nie jest w pełni czysty; ostatecznym sędzią jest próba od dziś w arenie.'

const registryName = 'wzorce-rejestr.jsonl'
const directions = ['long', 'short', 'z_ruchem_wczoraj', 'przeciw_ruchowi_wczoraj', 'z_luka', 'przeciw_luce']
const entries = ['otwarcie', 'zamkniecie']
const exits = ['zamkniecie', 'otwarcie']
const ruleKeys = ['id', 'hipoteza', 'symbole', 'kierunek', 'wejscie', 'wyjscie', 'warunki']
const conditionKeys = ['luka', 'lukaAbs', 'ruchWczoraj', 'ruchWczorajAbs', 'dzienTygodnia', 'smhPowyzejSma200', 'bezWynikow']
const gapSessions = ['dzis', 'wczoraj', 'jutro']
const moveSessions = ['wczoraj', 'dzis', 'jutro']

const mean = xs => xs.reduce((sum, value) => sum + value, 0) / xs.length
const median = xs => {
    const sorted = [...xs].sort((a, b) => a - b)
    const middle = Math.floor(sorted.length / 2)
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}
const spread = xs => {
    if (xs.length < 2) return null
    const average = mean(xs)
    return Math.sqrt(xs.reduce((sum, value) => sum + (value - average) ** 2, 0) / (xs.length - 1))
}
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

// Ten sam generator co w badanie.mjs (LCG), żeby konwencja ziarna była wspólna.
function rng(seed) {
    return () => {
        seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
        return seed / 4294967296
    }
}

// ---------------------------------------------------------------------------------------------
// 1. Walidacja reguły (w tym zabezpieczenie przed patrzeniem w przyszłość)
// ---------------------------------------------------------------------------------------------

function checkRange(name, value, sessionList, defaultSession, entry, label, errors) {
    if (!isObject(value)) {
        errors.push(label + ': warunek „' + name + '” musi być obiektem {min, max}')
        return null
    }
    const out = {}
    for (const key of Object.keys(value)) {
        if (!['min', 'max', 'sesja'].includes(key)) errors.push(label + ': warunek „' + name + '” ma nieznane pole „' + key + '”')
    }
    for (const key of ['min', 'max']) {
        if (value[key] === undefined) continue
        if (typeof value[key] !== 'number' || !Number.isFinite(value[key])) errors.push(label + ': „' + name + '.' + key + '” musi być liczbą (procenty)')
        else out[key] = value[key]
    }
    if (out.min === undefined && out.max === undefined && value.min === undefined && value.max === undefined) {
        errors.push(label + ': warunek „' + name + '” wymaga min lub max')
    }
    if (out.min !== undefined && out.max !== undefined && out.min > out.max) errors.push(label + ': w warunku „' + name + '” min jest większe niż max')
    const session = value.sesja ?? defaultSession
    if (!sessionList.includes(session)) errors.push(label + ': warunek „' + name + '” ma nieprawidłową sesję „' + session + '” (dozwolone: ' + sessionList.join(', ') + ')')
    else {
        out.sesja = session
        const isGap = name.startsWith('luka')
        if (session === 'jutro') {
            errors.push(label + ': warunek „' + name + '” używa jutrzejszej ' + (isGap ? 'luki' : 'wartości') +
                ', której nie znamy w chwili wejścia (patrzenie w przyszłość)')
        }
        if (!isGap && session === 'dzis' && entry === 'otwarcie') {
            errors.push(label + ': warunek „' + name + '” używa dzisiejszego zamknięcia, a wejście jest na otwarciu, kiedy zamknięcia jeszcze nie ma (patrzenie w przyszłość)')
        }
    }
    return out
}

// Zwraca { errors, rule }. rule to znormalizowana reguła (z rozwiniętymi symbolami i uzupełnionymi domyślnymi polami).
export function validateRule(raw, { basket = trialSymbols } = {}) {
    const errors = []
    const label = 'Reguła „' + (isObject(raw) && typeof raw.id === 'string' ? raw.id : '?') + '”'
    if (!isObject(raw)) return { errors: [label + ': reguła musi być obiektem JSON'], rule: null }
    for (const key of Object.keys(raw)) if (!ruleKeys.includes(key)) errors.push(label + ': nieznane pole „' + key + '”')
    if (typeof raw.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(raw.id)) errors.push(label + ': „id” musi być krótkim napisem (litery, cyfry, _ . -)')
    if (typeof raw.hipoteza !== 'string' || !raw.hipoteza.trim()) errors.push(label + ': „hipoteza” musi być zdaniem opisującym zależność')
    let symbols = null
    if (raw.symbole === 'koszyk') symbols = [...basket]
    else if (Array.isArray(raw.symbole) && raw.symbole.length && raw.symbole.every(s => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9.-]{0,11}$/.test(s))) {
        symbols = [...new Set(raw.symbole.map(s => s.toUpperCase()))]
    } else errors.push(label + ': „symbole” to lista symboli (np. ["MU"]) albo "koszyk"')
    if (!directions.includes(raw.kierunek)) errors.push(label + ': „kierunek” musi być jednym z: ' + directions.join(', '))
    if (!entries.includes(raw.wejscie)) errors.push(label + ': „wejscie” musi być „otwarcie” albo „zamkniecie”')
    let exit = null
    if (!isObject(raw.wyjscie)) errors.push(label + ': „wyjscie” musi mieć postać { typ, sesjePo }')
    else {
        for (const key of Object.keys(raw.wyjscie)) if (!['typ', 'sesjePo'].includes(key)) errors.push(label + ': „wyjscie” ma nieznane pole „' + key + '”')
        const { typ, sesjePo } = raw.wyjscie
        if (!exits.includes(typ)) errors.push(label + ': „wyjscie.typ” musi być „zamkniecie” albo „otwarcie”')
        if (!Number.isInteger(sesjePo) || sesjePo < 0 || sesjePo > protocol.maxSessionsAfter) {
            errors.push(label + ': „wyjscie.sesjePo” musi być liczbą całkowitą od 0 do ' + protocol.maxSessionsAfter)
        }
        if (exits.includes(typ) && Number.isInteger(sesjePo) && sesjePo >= 0 && sesjePo <= protocol.maxSessionsAfter) {
            exit = { typ, sesjePo }
            if (entries.includes(raw.wejscie) && slotOf(sesjePo, typ) <= slotOf(0, raw.wejscie)) {
                errors.push(label + ': wyjście musi wypadać po wejściu (wejście na ' + (raw.wejscie === 'otwarcie' ? 'otwarciu' : 'zamknięciu') +
                    ' i wyjście na ' + (typ === 'otwarcie' ? 'otwarciu' : 'zamknięciu') + ' po ' + sesjePo + ' sesjach nie daje okna w przód)')
            }
        }
    }
    const conditions = {}
    if (raw.warunki !== undefined) {
        if (!isObject(raw.warunki)) errors.push(label + ': „warunki” muszą być obiektem')
        else {
            for (const key of Object.keys(raw.warunki)) if (!conditionKeys.includes(key)) errors.push(label + ': nieznany warunek „' + key + '” (dozwolone: ' + conditionKeys.join(', ') + ')')
            const w = raw.warunki
            for (const name of ['luka', 'lukaAbs']) if (w[name] !== undefined) {
                const range = checkRange(name, w[name], gapSessions, 'dzis', raw.wejscie, label, errors)
                if (range) conditions[name] = range
            }
            for (const name of ['ruchWczoraj', 'ruchWczorajAbs']) if (w[name] !== undefined) {
                const range = checkRange(name, w[name], moveSessions, 'wczoraj', raw.wejscie, label, errors)
                if (range) conditions[name] = range
            }
            if (w.dzienTygodnia !== undefined) {
                if (Array.isArray(w.dzienTygodnia) && w.dzienTygodnia.length && w.dzienTygodnia.every(d => Number.isInteger(d) && d >= 1 && d <= 5)) {
                    conditions.dzienTygodnia = [...new Set(w.dzienTygodnia)].sort((a, b) => a - b)
                } else errors.push(label + ': „dzienTygodnia” to lista dni 1..5 (1 = poniedziałek)')
            }
            for (const name of ['smhPowyzejSma200', 'bezWynikow']) if (w[name] !== undefined) {
                if (typeof w[name] === 'boolean') conditions[name] = w[name]
                else errors.push(label + ': „' + name + '” musi być true albo false')
            }
            if (conditions.bezWynikow === false) delete conditions.bezWynikow
        }
    }
    if (errors.length) return { errors, rule: null }
    return {
        errors,
        rule: { id: raw.id, hipoteza: raw.hipoteza.trim(), symbole: symbols, kierunek: raw.kierunek, wejscie: raw.wejscie, wyjscie: exit, warunki: conditions },
    }
}

// Pozycja na osi czasu: 2 × numer sesji + (0 dla otwarcia, 1 dla zamknięcia).
function slotOf(session, kind) {
    return 2 * session + (kind === 'zamkniecie' ? 1 : 0)
}

function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical)
    if (isObject(value)) return Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => [key, canonical(value[key])]))
    return value
}

// Hash opisuje samą zależność (bez id i zdania hipotezy), więc zmiana nazwy reguły nie obchodzi rejestru.
export function ruleHash(rule) {
    const core = { symbole: [...rule.symbole].sort(), kierunek: rule.kierunek, wejscie: rule.wejscie, wyjscie: rule.wyjscie, warunki: rule.warunki }
    return createHash('sha256').update(JSON.stringify(canonical(core))).digest('hex')
}

export function validateStudy(study, options) {
    const errors = []
    if (!isObject(study)) throw new Error('Plik badania musi być obiektem { opis, reguly: [...] }.')
    if (typeof study.opis !== 'string' || !study.opis.trim()) errors.push('Badanie wymaga pola „opis”.')
    if (!Array.isArray(study.reguly) || !study.reguly.length) errors.push('Badanie wymaga niepustej listy „reguly”.')
    const rules = []
    const ids = new Set()
    for (const raw of Array.isArray(study.reguly) ? study.reguly : []) {
        const result = validateRule(raw, options)
        errors.push(...result.errors)
        if (result.rule) {
            if (ids.has(result.rule.id)) errors.push('Reguła „' + result.rule.id + '”: powtórzone id w badaniu')
            ids.add(result.rule.id)
            rules.push(result.rule)
        }
    }
    if (errors.length) throw new Error('Badanie odrzucone przez walidator:\n - ' + errors.join('\n - '))
    return rules
}

// ---------------------------------------------------------------------------------------------
// 2. Dane i rachunek
// ---------------------------------------------------------------------------------------------

function dividendsBetween(dividends, entryDay, exitDay) {
    // Dywidenda z datą ex w przedziale (dzień wejścia, dzień wyjścia]: jak w próbach (proby.mjs).
    return (dividends ?? []).reduce((sum, row) =>
        row.date > entryDay && row.date <= exitDay && Number.isFinite(row.amount) && row.amount > 0 ? sum + row.amount : sum, 0)
}

// Wspólne daty spółki i SMH; dla samego SMH benchmark jest tą samą serią (nadwyżka wtedy nie istnieje).
export function prepareSeries(symbol, bars, benchmarkBars, dividends = [], benchmarkDividends = []) {
    const self = symbol === 'SMH'
    const byDate = new Map(benchmarkBars.map(bar => [bar.date, bar]))
    const rows = []
    for (const bar of bars) {
        const match = self ? bar : byDate.get(bar.date)
        if (match) rows.push({ date: bar.date, open: bar.open, close: bar.close, bOpen: match.open, bClose: match.close })
    }
    const n = rows.length
    const a = new Array(n).fill(null)
    const b = new Array(n).fill(null)
    for (let j = 1; j < n; j++) {
        a[j] = Math.log(rows[j].close / rows[j - 1].close)
        b[j] = Math.log(rows[j].bClose / rows[j - 1].bClose)
    }
    // beta(e): nachylenie OLS z 63 zwrotów r[e-63..e-1], czyli bez dnia wejścia e.
    const beta = new Array(n).fill(null)
    if (!self) for (let e = protocol.betaSessions + 1; e < n; e++) {
        const xs = b.slice(e - protocol.betaSessions, e)
        const ys = a.slice(e - protocol.betaSessions, e)
        const xMean = mean(xs), yMean = mean(ys)
        let cross = 0, base = 0
        for (let k = 0; k < xs.length; k++) {
            cross += (ys[k] - yMean) * (xs[k] - xMean)
            base += (xs[k] - xMean) ** 2
        }
        beta[e] = base > 0 ? cross / base : null
    }
    // Reżim SMH na zamknięciu sesji j: zamknięcie powyżej SMA200 z 200 zamknięć kończących się w j.
    const above = new Array(n).fill(null)
    let sum = 0
    for (let j = 0; j < n; j++) {
        sum += rows[j].bClose
        if (j >= protocol.smaSessions) sum -= rows[j - protocol.smaSessions].bClose
        if (j >= protocol.smaSessions - 1) above[j] = rows[j].bClose > sum / protocol.smaSessions
    }
    return { symbol, self, rows, beta, above, dividends, benchmarkDividends }
}

const gapAt = (s, i) => i >= 1 ? s.rows[i].open / s.rows[i - 1].close - 1 : null
const moveAt = (s, i) => i >= 1 ? s.rows[i].close / s.rows[i - 1].close - 1 : null

function sideFor(kind, s, e) {
    if (kind === 'long' || kind === 'short') return kind
    const value = kind.endsWith('luka') || kind.endsWith('luce') ? gapAt(s, e) : moveAt(s, e - 1)
    if (value === null || value === 0) return null
    const withIt = kind === 'z_ruchem_wczoraj' || kind === 'z_luka'
    return (value > 0) === withIt ? 'long' : 'short'
}

function inRange(value, range, absolute) {
    if (value === null) return false
    const percent = (absolute ? Math.abs(value) : value) * 100
    return (range.min === undefined || percent >= range.min) && (range.max === undefined || percent <= range.max)
}

function conditionsHold(w, s, e) {
    if (w.luka && !inRange(w.luka.sesja === 'wczoraj' ? gapAt(s, e - 1) : gapAt(s, e), w.luka, false)) return false
    if (w.lukaAbs && !inRange(w.lukaAbs.sesja === 'wczoraj' ? gapAt(s, e - 1) : gapAt(s, e), w.lukaAbs, true)) return false
    if (w.ruchWczoraj && !inRange(w.ruchWczoraj.sesja === 'dzis' ? moveAt(s, e) : moveAt(s, e - 1), w.ruchWczoraj, false)) return false
    if (w.ruchWczorajAbs && !inRange(w.ruchWczorajAbs.sesja === 'dzis' ? moveAt(s, e) : moveAt(s, e - 1), w.ruchWczorajAbs, true)) return false
    if (w.dzienTygodnia && !w.dzienTygodnia.includes(new Date(s.rows[e].date + 'T12:00:00Z').getUTCDay())) return false
    if (w.smhPowyzejSma200 !== undefined && (e < 1 || s.above[e - 1] !== w.smhPowyzejSma200)) return false
    return true
}

// Pierwsza cena po publikacji: oś czasu w "pozycjach" (2 × sesja + 0 otwarcie / 1 zamknięcie). null = poza danymi.
export function reactionSlots(isoTimes, dates) {
    const slots = []
    for (const iso of isoTimes) {
        const at = Date.parse(iso)
        if (!Number.isFinite(at)) continue
        const day = nyDate.format(at)
        let i = dates.findIndex(date => date >= day)
        if (i < 0) continue
        if (dates[i] === day) {
            if (at <= regularOpen(day)) slots.push(2 * i)
            else if (at <= regularClose(day)) slots.push(2 * i + 1)
            else if (i + 1 < dates.length) slots.push(2 * (i + 1))
        } else slots.push(2 * i)
    }
    return slots.sort((x, y) => x - y)
}

const quarterOf = date => date.slice(0, 4) + '-' + Math.ceil(Number(date.slice(5, 7)) / 3)

// Typ placebo wg protokołu v2: z warunkami = losowe dni; kierunkowa bez warunków = tasowanie kierunków; stały kierunek bez warunków = nie dotyczy.
export function placeboMode(rule) {
    if (Object.keys(rule.warunki ?? {}).length) return 'losowe-dni'
    return rule.kierunek === 'long' || rule.kierunek === 'short' ? 'nie-dotyczy' : 'tasowanie-kierunkow'
}

// Wszystkie możliwe okna reguły (pula do placebo) i okna, w których reguła faktycznie wchodzi (transakcje).
export function runRule(s, rule, { fee = protocol.fee, earnings = null } = {}) {
    const { rows } = s
    const n = rows.length
    const k = rule.wyjscie.sesjePo
    const slotEntry0 = slotOf(0, rule.wejscie)
    const hold = slotOf(k, rule.wyjscie.typ) - slotEntry0
    const spacing = Math.ceil(hold / 2)
    const trades = []
    const pool = []
    const bothSides = placeboMode(rule) === 'tasowanie-kierunkow'
    let skippedNoBeta = 0
    let freeSlot = -Infinity
    for (let e = 0; e + k < n; e++) {
        const x = e + k
        const slotEntry = 2 * e + (rule.wejscie === 'zamkniecie' ? 1 : 0)
        const slotExit = 2 * x + (rule.wyjscie.typ === 'zamkniecie' ? 1 : 0)
        if (earnings && (rows[e].date < earnings.from || earnings.slots.some(slot => slot >= slotEntry && slot <= slotExit))) continue
        const beta = s.self ? null : s.beta[e]
        if (!s.self && beta === null) {
            skippedNoBeta++
            continue
        }
        const side = sideFor(rule.kierunek, s, e)
        if (side === null) continue
        const entryRow = rows[e], exitRow = rows[x]
        const entryPrice = rule.wejscie === 'otwarcie' ? entryRow.open : entryRow.close
        const exitPrice = rule.wyjscie.typ === 'otwarcie' ? exitRow.open : exitRow.close
        const outcome = sd => {
            const borrow = sd === 'short' ? borrowFraction(entryRow.date, exitRow.date) : 0
            const netSide = directionalReturn(sd, entryPrice, exitPrice, fee, dividendsBetween(s.dividends, entryRow.date, exitRow.date), borrow)
            let benchSide = null, excessSide = null
            if (!s.self) {
                const benchEntry = rule.wejscie === 'otwarcie' ? entryRow.bOpen : entryRow.bClose
                const benchExit = rule.wyjscie.typ === 'otwarcie' ? exitRow.bOpen : exitRow.bClose
                benchSide = directionalReturn(sd, benchEntry, benchExit, fee, dividendsBetween(s.benchmarkDividends, entryRow.date, exitRow.date), borrow)
                excessSide = netSide - beta * benchSide
            }
            return { net: netSide, bench: benchSide, excess: excessSide, measure: excessSide ?? netSide }
        }
        const { net, bench, excess, measure } = outcome(side)
        pool.push({ idx: e, date: entryRow.date, measure })
        if (slotEntry < freeSlot || !conditionsHold(rule.warunki, s, e)) continue
        freeSlot = slotExit
        const regimeFlag = e >= 1 ? s.above[e - 1] : null
        const measureBy = bothSides ? { long: outcome('long').measure, short: outcome('short').measure } : undefined
        trades.push({ symbol: s.symbol, side, entry: entryRow.date, exit: exitRow.date, entryIdx: e, beta, net, bench, excess, measure, measureBy,
            regime: regimeFlag === null ? null : regimeFlag ? 'powyzej' : 'ponizej', quarter: quarterOf(entryRow.date) })
    }
    return { trades, pool, spacing, skippedNoBeta }
}

// ---------------------------------------------------------------------------------------------
// 3. Statystyka: placebo, bootstrap, miary okresu
// ---------------------------------------------------------------------------------------------

function makePool(entriesList) {
    const idx = entriesList.map(row => row.idx)
    return { idx, val: entriesList.map(row => row.measure), contiguous: idx.every((value, i) => i === 0 || value === idx[i - 1] + 1) }
}

function maxPacking(pool, spacing) {
    if (pool.maxPack !== undefined) return pool.maxPack
    let count = 0, last = -Infinity
    for (const index of pool.idx) if (index - last >= spacing) { count++; last = index }
    return pool.maxPack = count
}

// Suma `count` wejść odległych co najmniej o `spacing` sesji; null, gdy się nie da.
function sampleSum(random, pool, count, spacing) {
    const n = pool.val.length
    if (count < 1) return 0
    if (spacing === 1 || pool.contiguous) {
        const step = spacing - 1
        const slots = n - (count - 1) * step
        if (slots < count) return null
        const chosen = new Uint8Array(slots)
        // Losowanie Floyda: równomierny podzbiór `count` z `slots` miejsc.
        for (let j = slots - count; j < slots; j++) {
            const candidate = Math.floor(random() * (j + 1))
            if (chosen[candidate]) chosen[j] = 1
            else chosen[candidate] = 1
        }
        let sum = 0, rank = 0
        for (let slot = 0; slot < slots; slot++) if (chosen[slot]) sum += pool.val[slot + rank++ * step]
        return sum
    }
    // Pula z dziurami (np. wycięte okna wyników): losowa kolejność i zachłanne dobieranie bez nakładania.
    if (maxPacking(pool, spacing) < count) return null
    const low = pool.idx[0]
    const order = Array.from({ length: n }, (_, i) => i)
    for (let attempt = 0; attempt < 50; attempt++) {
        for (let i = n - 1; i > 0; i--) {
            const j = Math.floor(random() * (i + 1))
            ;[order[i], order[j]] = [order[j], order[i]]
        }
        const taken = new Uint8Array(pool.idx[n - 1] - low + 1)
        let accepted = 0, sum = 0
        for (const i of order) {
            const position = pool.idx[i] - low
            let free = true
            for (let d = Math.max(0, position - spacing + 1); d <= Math.min(taken.length - 1, position + spacing - 1); d++) if (taken[d]) { free = false; break }
            if (!free) continue
            taken[position] = 1
            sum += pool.val[i]
            if (++accepted === count) return sum
        }
    }
    return null
}

// Percentyl obserwowanej średniej wśród losowań (0..100, środkowa ranga przy remisach: reguła biorąca wszystkie
// dostępne dni dostaje 50, a nie 100). groups: [{ pool: { idx, val, contiguous }, count }]
export function placeboPercentile(groups, observed, spacing, draws = protocol.placeboDraws, seed = protocol.placeboSeed) {
    const total = groups.reduce((sum, group) => sum + group.count, 0)
    if (!total || !draws || observed === null) return null
    const random = rng(seed)
    let below = 0, ties = 0
    for (let repetition = 0; repetition < draws; repetition++) {
        let sum = 0
        for (const group of groups) {
            if (!group.count) continue
            const part = sampleSum(random, group.pool, group.count, spacing)
            if (part === null) return null
            sum += part
        }
        const comparison = sum / total
        if (Math.abs(comparison - observed) <= 1e-12) ties++
        else if (comparison < observed) below++
    }
    return 100 * (below + ties / 2) / draws
}

// Percentyl obserwowanej średniej wśród średnich z losowo przetasowanymi kierunkami między tymi samymi transakcjami
// (zachowana liczba longów i shortów). Transakcje: { side, measureBy: { long, short } }.
export function shufflePercentile(trades, draws = protocol.shuffleDraws, seed = protocol.shuffleSeed) {
    const n = trades.length
    if (!n || !draws || trades.some(t => !t.measureBy)) return null
    const longs = trades.filter(t => t.side === 'long').length
    const observed = trades.reduce((sum, t) => sum + t.measureBy[t.side], 0) / n
    const diff = trades.map(t => t.measureBy.long - t.measureBy.short)
    const sumLong = trades.reduce((sum, t) => sum + t.measureBy.long, 0)
    const sumShort = sumLong - diff.reduce((sum, value) => sum + value, 0)
    // Losujemy mniejszą z dwóch grup (longi albo shorty) częściowym tasowaniem Fishera-Yatesa.
    const pickLongs = longs <= n - longs
    const size = pickLongs ? longs : n - longs
    const order = Array.from({ length: n }, (_, i) => i)
    const random = rng(seed)
    let below = 0, ties = 0
    for (let repetition = 0; repetition < draws; repetition++) {
        let chosen = 0
        for (let i = 0; i < size; i++) {
            const j = i + Math.floor(random() * (n - i))
            const swap = order[i]
            order[i] = order[j]
            order[j] = swap
            chosen += diff[order[i]]
        }
        // Wylosowane longi: shorty + suma różnic; wylosowane shorty: longi − suma różnic.
        const comparison = (pickLongs ? sumShort + chosen : sumLong - chosen) / n
        if (Math.abs(comparison - observed) <= 1e-12) ties++
        else if (comparison < observed) below++
    }
    return 100 * (below + ties / 2) / draws
}

// 90% przedział średniej z bootstrapu blokowego po kwartałach.
export function blockInterval(trades, value, draws = protocol.bootstrapDraws, seed = protocol.bootstrapSeed) {
    const groups = new Map()
    for (const trade of trades) {
        const v = value(trade)
        if (v === null) return null
        const block = groups.get(trade.quarter) ?? { total: 0, count: 0 }
        block.total += v
        block.count++
        groups.set(trade.quarter, block)
    }
    const blocks = [...groups.values()]
    if (blocks.length < 4) return null
    const random = rng(seed)
    const samples = Array.from({ length: draws }, () => {
        let sum = 0, count = 0
        for (let i = 0; i < blocks.length; i++) {
            const block = blocks[Math.floor(random() * blocks.length)]
            sum += block.total
            count += block.count
        }
        return sum / count
    }).sort((a, b) => a - b)
    return [samples[Math.floor(draws * 0.05)], samples[Math.floor(draws * 0.95)]]
}

function stats(trades) {
    const n = trades.length
    if (!n) return { n: 0, srednia: null, mediana: null, odsetekZyskow: null, nadwyzka: null, odchylenie: null, przedzial90: null, przedzial90Nadwyzka: null }
    const net = trades.map(t => t.net)
    const hasExcess = trades.every(t => t.excess !== null)
    return {
        n, srednia: mean(net), mediana: median(net), odsetekZyskow: net.filter(v => v > 0).length / n,
        nadwyzka: hasExcess ? mean(trades.map(t => t.excess)) : null, odchylenie: spread(net),
        przedzial90: blockInterval(trades, t => t.net),
        przedzial90Nadwyzka: hasExcess ? blockInterval(trades, t => t.excess) : null,
    }
}

const within = (date, period) => date >= period.from && date <= period.to

function periodResult(label, period, runs, spacing, mode = 'losowe-dni') {
    const trades = runs.flatMap(run => run.trades.filter(t => within(t.entry, period)))
    const result = { etykieta: label, od: period.from, do: period.to, ...stats(trades), placeboTyp: mode }
    if (mode === 'nie-dotyczy' || !trades.length) result.placebo = null
    else if (mode === 'tasowanie-kierunkow') result.placebo = shufflePercentile(trades)
    else {
        const groups = runs.map(run => ({
            pool: makePool(run.pool.filter(row => within(row.date, period))),
            count: run.trades.filter(t => within(t.entry, period)).length,
        }))
        result.placebo = placeboPercentile(groups, mean(trades.map(t => t.measure)), spacing)
    }
    return result
}

// Średnia całego okresu po usunięciu roku z największą sumą zwrotów netto.
export function withoutBestYear(trades) {
    const byYear = new Map()
    for (const t of trades) byYear.set(t.entry.slice(0, 4), (byYear.get(t.entry.slice(0, 4)) ?? 0) + t.net)
    if (!byYear.size) return { rok: null, n: 0, srednia: null }
    const best = [...byYear.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0]
    const rest = trades.filter(t => t.entry.slice(0, 4) !== best)
    return { rok: best, n: rest.length, srednia: rest.length ? mean(rest.map(t => t.net)) : null }
}

const percentText = value => value === null || value === undefined ? '—' : (value > 0 ? '+' : '') + (value * 100).toFixed(3) + '%'

// Werdykt wg protokołu; zwraca listę niespełnionych warunków (pusta = przeżyła).
export function judge(result, ruleCount) {
    const failed = []
    const need = 100 * (1 - protocol.discoveryAlpha / ruleCount)
    const parts = [[result.okresy.odkrycie, 'odkrycie', need], [result.okresy.sprawdzenie, 'sprawdzenie', protocol.checkPlaceboPercentile]]
    for (const [period, name, required] of parts) {
        if (!period || !(period.n > 0)) {
            failed.push(name + ': brak transakcji')
            continue
        }
        if (!(period.srednia > 0)) failed.push(name + ': średnia netto ' + percentText(period.srednia) + ' nie jest dodatnia')
        if (period.placeboTyp === 'nie-dotyczy') {
            // Stały kierunek bez warunków: placebo nie ma sensu; w odkryciu liczy się dolna granica bootstrapu średniej netto.
            if (name === 'odkrycie') {
                const lower = period.przedzial90?.[0] ?? null
                if (lower === null) failed.push(name + ': brak przedziału bootstrapu średniej netto')
                else if (!(lower > 0)) failed.push(name + ': dolna granica 90% przedziału bootstrapu średniej netto ' + percentText(lower) + ' nie jest dodatnia')
            }
            continue
        }
        if (period.placebo === null || period.placebo === undefined) failed.push(name + ': brak percentyla placebo')
        else if (!(period.placebo >= required)) failed.push(name + ': percentyl placebo ' + period.placebo.toFixed(1) + ' poniżej wymaganego ' + required.toFixed(2))
    }
    const positive = result.podokresy.filter(p => p.n > 0 && p.srednia > 0).length
    if (positive < protocol.minPositiveSubperiods) {
        failed.push('podokresy: średnia netto dodatnia w ' + positive + ' z ' + result.podokresy.length + ' (wymagane ' + protocol.minPositiveSubperiods + ')')
    }
    const trimmed = result.bezNajlepszegoRoku
    if (!trimmed || !(trimmed.srednia > 0)) {
        failed.push('bez najlepszego roku' + (trimmed?.rok ? ' (' + trimmed.rok + ')' : '') + ': średnia netto ' + percentText(trimmed?.srednia ?? null) + ' nie jest dodatnia')
    }
    return failed
}

// ---------------------------------------------------------------------------------------------
// 4. Ocena reguły i badania
// ---------------------------------------------------------------------------------------------

export function evaluateRule(rule, seriesBySymbol, { ruleCount, fee = protocol.fee, earnings = {} } = {}) {
    const mode = placeboMode(rule)
    const base = { id: rule.id, hipoteza: rule.hipoteza, hash: ruleHash(rule), regula: rule, wersjaProtokolu: protocol.version, placeboTyp: mode }
    let earningsInfo = null
    const runs = []
    let spacing = 1
    for (const symbol of rule.symbole) {
        const s = seriesBySymbol[symbol]
        let filter = null
        if (rule.warunki.bezWynikow) {
            const times = earnings[symbol]
            if (!times || !times.length) {
                return { ...base, werdykt: 'nieokreślona', niespelnione: ['bezWynikow: brak dat publikacji wyników dla ' + symbol + ' (nieznane, nie zgaduję)'], wyniki: 'nieznane', n: 0 }
            }
            const slots = reactionSlots(times, s.rows.map(row => row.date))
            filter = { slots, from: [...times].sort()[0].slice(0, 10) }
            earningsInfo = { ...(earningsInfo ?? {}), [symbol]: { odDnia: filter.from, publikacje: times.length } }
        }
        const run = runRule(s, rule, { fee, earnings: filter })
        spacing = run.spacing
        runs.push(run)
    }
    const trades = runs.flatMap(run => run.trades).sort((a, b) => a.entry.localeCompare(b.entry) || a.symbol.localeCompare(b.symbol))
    const result = {
        ...base, n: trades.length, wyniki: rule.warunki.bezWynikow ? earningsInfo : undefined,
        pominieteBezBety: runs.reduce((sum, run) => sum + run.skippedNoBeta, 0),
        okresy: {
            calosc: periodResult('całość', { from: '0000-01-01', to: '9999-12-31' }, runs, spacing, mode),
            odkrycie: periodResult(protocol.discovery.label, protocol.discovery, runs, spacing, mode),
            sprawdzenie: periodResult(protocol.check.label, protocol.check, runs, spacing, mode),
        },
        podokresy: protocol.subperiods.map(period => periodResult(period.label, period, runs, spacing, mode)),
        rezimy: {
            powyzejSma200: { etykieta: 'SMH powyżej SMA200', ...stats(trades.filter(t => t.regime === 'powyzej')) },
            ponizejSma200: { etykieta: 'SMH poniżej SMA200', ...stats(trades.filter(t => t.regime === 'ponizej')) },
            nieznany: trades.filter(t => t.regime === null).length,
        },
        symbole: Object.fromEntries(runs.map((run, i) => [rule.symbole[i], { n: run.trades.length, srednia: run.trades.length ? mean(run.trades.map(t => t.net)) : null }])),
        bezNajlepszegoRoku: withoutBestYear(trades),
    }
    const failed = judge(result, ruleCount)
    result.werdykt = failed.length ? 'odpada' : 'przeżyła'
    result.niespelnione = failed
    return result
}

export function shortResult(result) {
    const pick = p => ({ n: p.n, srednia: p.srednia, placebo: p.placebo, placeboTyp: p.placeboTyp ?? 'losowe-dni', dolnaGranica90: p.przedzial90?.[0] ?? null })
    return {
        wersjaProtokolu: protocol.version, placeboTyp: result.placeboTyp, transakcje: result.n, odkrycie: pick(result.okresy.odkrycie), sprawdzenie: pick(result.okresy.sprawdzenie),
        podokresyDodatnie: result.podokresy.filter(p => p.n > 0 && p.srednia > 0).length, niespelnione: result.niespelnione,
    }
}

// Rozkład dnia na otwarcie→zamknięcie i noc (kontrola sensu danych, bez kosztów).
export function dailyDecomposition(bars) {
    const day = [], night = [], total = []
    for (let i = 0; i < bars.length; i++) {
        day.push(bars[i].close / bars[i].open - 1)
        if (i > 0) {
            night.push(bars[i].open / bars[i - 1].close - 1)
            total.push(bars[i].close / bars[i - 1].close - 1)
        }
    }
    const dayMean = mean(day.slice(1)), nightMean = mean(night), totalMean = mean(total)
    return { sesje: bars.length, otwarcieZamkniecie: dayMean, noc: nightMean, zamkniecieZamkniecie: totalMean, suma: dayMean + nightMean, roznica: totalMean - (dayMean + nightMean) }
}

export async function evaluateStudy(study, { loadMarket, loadEarnings, fee = protocol.fee, now = new Date(), only = null } = {}) {
    const allRules = validateStudy(study)
    // Liczba reguł do progu placebo to cała rodzina z pliku, także gdy liczymy tylko część (only = zbiór id).
    const rules = only ? allRules.filter(rule => only.has(rule.id)) : allRules
    const symbols = [...new Set(rules.flatMap(rule => rule.symbole))]
    const need = [...new Set([...symbols, 'SMH'])]
    const { data, errors = {} } = await loadMarket(need, now)
    const missing = need.filter(symbol => !data[symbol]?.bars?.length)
    if (missing.length) throw new Error('Brak notowań: ' + missing.map(symbol => symbol + ' (' + (errors[symbol] ?? 'brak') + ')').join(' · '))
    const series = Object.fromEntries(symbols.map(symbol => [symbol, prepareSeries(symbol, data[symbol].bars, data.SMH.bars, data[symbol].dividends ?? [], data.SMH.dividends ?? [])]))
    const earnings = {}
    if (rules.some(rule => rule.warunki.bezWynikow) && loadEarnings) {
        for (const symbol of symbols) earnings[symbol] = await loadEarnings(symbol, now)
    }
    const results = rules.map(rule => evaluateRule(rule, series, { ruleCount: allRules.length, fee, earnings }))
    return {
        at: now.toISOString(), opis: study.opis, liczbaRegul: allRules.length,
        protokol: protocol, progPlaceboOdkrycie: 100 * (1 - protocol.discoveryAlpha / allRules.length),
        dane: Object.fromEntries(symbols.map(symbol => [symbol, { od: series[symbol].rows[0]?.date ?? null, do: series[symbol].rows.at(-1)?.date ?? null, sesje: series[symbol].rows.length }])),
        uwaga: caveat, wyniki: results,
    }
}

// ---------------------------------------------------------------------------------------------
// 5. Rejestr (tylko dopisywanie)
// ---------------------------------------------------------------------------------------------

const rootDir = fileURLToPath(new URL('.', import.meta.url))

export function readRegistry(dir = rootDir) {
    const file = join(dir, registryName)
    if (!existsSync(file)) return []
    return readFileSync(file, 'utf8').split(/\r?\n/).filter(line => line.trim()).map((line, i) => {
        try {
            return JSON.parse(line)
        } catch {
            throw new Error('Rejestr ' + registryName + ' ma uszkodzoną linię ' + (i + 1) + '; nie edytuj go ręcznie.')
        }
    })
}

export function appendRegistry(events, dir = rootDir) {
    if (!events.length) return
    appendFileSync(join(dir, registryName), events.map(event => JSON.stringify(event)).join('\n') + '\n', 'utf8')
}

export function registrySummary(events) {
    // Każda reguła (hash) liczy się raz, według najnowszego werdyktu (korekta protokołu dopisuje nowszy wpis).
    const latest = new Map()
    for (const event of events) latest.set(event.hashReguly, event)
    return { sprawdzone: latest.size, przezyly: [...latest.values()].filter(event => event.werdykt === 'przeżyła').length, ostatnie: events.slice(-10).reverse() }
}

function atomicWrite(file, content) {
    const temporary = file + '.' + process.pid + '.tmp'
    writeFileSync(temporary, content, 'utf8')
    try {
        renameSync(temporary, file)
    } finally {
        rmSync(temporary, { force: true })
    }
}

// ---------------------------------------------------------------------------------------------
// 6. Polecenia
// ---------------------------------------------------------------------------------------------

const syntax = 'Składnia: papier wzorce test <plik.json> [--json] [--zapisz] [--przelicz] [--korekta] | papier wzorce rejestr [--json]'

async function defaultLoadMarket(symbols, now) {
    const { marketData } = await import('./papier.mjs')
    const { data, errors } = await marketData(symbols, now, false, { from: protocol.dataFrom })
    return { data, errors }
}

async function defaultLoadEarnings(symbol, now) {
    const { earningsReleases } = await import('./wyniki.mjs')
    return earningsReleases(symbol, now)
}

const pad = (text, width) => String(text).padEnd(width)
const placeboText = value => value === null || value === undefined ? '—' : value.toFixed(1)
// Komórka tabeli: percentyl placebo (z dopiskiem „kier.” przy tasowaniu kierunków) albo dolna granica bootstrapu, gdy placebo nie dotyczy.
const placeboCell = p => {
    if (!p) return '—'
    if (p.placeboTyp === 'nie-dotyczy') return 'n/d dg' + percentText(p.dolnaGranica90 ?? p.przedzial90?.[0] ?? null)
    return placeboText(p.placebo) + (p.placeboTyp === 'tasowanie-kierunkow' ? ' kier.' : '')
}

function printTable(report, print) {
    print('Badanie ' + report.badanie + ' · ' + report.liczbaRegul + ' reguł · próg placebo w odkryciu ' + report.progPlaceboOdkrycie.toFixed(2) +
        ' · dane do ' + (Object.values(report.dane).map(row => row.do).filter(Boolean).sort().at(-1) ?? '—'))
    print(report.opis)
    const w = Math.max(8, ...report.wyniki.map(row => row.id.length)) + 2
    print(pad('reguła', w) + pad('trans.', 8) + pad('netto odkr.', 13) + pad('netto spr.', 13) + pad('plac. odkr.', 17) + pad('plac. spr.', 17) + pad('podokr.', 9) + 'werdykt')
    for (const row of report.wyniki) {
        if (row.duplikat) {
            const stored = row.wynikRejestr
            print(pad(row.id, w) + pad(stored.wynik?.transakcje ?? '—', 8) + pad(percentText(stored.wynik?.odkrycie.srednia), 13) + pad(percentText(stored.wynik?.sprawdzenie.srednia), 13) +
                pad(placeboCell(stored.wynik?.odkrycie), 17) + pad(placeboCell(stored.wynik?.sprawdzenie), 17) + pad((stored.wynik?.podokresyDodatnie ?? '—') + '/4', 9) +
                stored.werdykt + ' (z rejestru)')
            continue
        }
        if (row.werdykt === 'nieokreślona') {
            print(pad(row.id, w) + pad('—', 8) + pad('—', 13) + pad('—', 13) + pad('—', 17) + pad('—', 17) + pad('—', 9) + row.werdykt)
            continue
        }
        const d = row.okresy.odkrycie, c = row.okresy.sprawdzenie
        print(pad(row.id, w) + pad(row.n, 8) + pad(percentText(d.srednia), 13) + pad(percentText(c.srednia), 13) + pad(placeboCell(d), 17) +
            pad(placeboCell(c), 17) + pad(row.podokresy.filter(p => p.n > 0 && p.srednia > 0).length + '/4', 9) + row.werdykt + (row.korekta ? ' (korekta ' + protocol.version + ')' : ''))
    }
    for (const row of report.wyniki) {
        if (row.duplikat) print('UWAGA ' + row.id + ': identyczna reguła (hash ' + row.hash.slice(0, 12) + ') była już sprawdzona ' + row.wynikRejestr.at.slice(0, 10) +
            ' w badaniu ' + row.wynikRejestr.badanie + '; nie liczę jej drugi raz.')
        else if (row.niespelnione?.length) print(row.id + ' (' + row.werdykt + '): ' + row.niespelnione.join('; '))
        if (row.korekta) print('UWAGA ' + row.id + ': korekta protokołu ' + protocol.version + '; ta sama reguła, nowy werdykt (poprzedni: ' + row.poprzedni.werdykt + ', ' + row.poprzedni.wersjaProtokolu + ') dopisany do rejestru tylko z --zapisz; reguła nie liczy się drugi raz.')
        else if (row.duplikatPrzeliczony) print('UWAGA ' + row.id + ': reguła jest już w rejestrze; wynik przeliczono tylko do wglądu i nie liczy się drugi raz.')
    }
    print(report.uwaga)
}

export async function testCommand(args, { dir = rootDir, loadMarket = defaultLoadMarket, loadEarnings = defaultLoadEarnings, now = new Date(), print = console.log, fee = protocol.fee } = {}) {
    const flags = args.filter(arg => arg.startsWith('--'))
    const files = args.filter(arg => !arg.startsWith('--'))
    if (files.length !== 1 || flags.some(flag => !['--json', '--zapisz', '--przelicz', '--korekta'].includes(flag))) throw new Error(syntax)
    const outputJson = flags.includes('--json'), persist = flags.includes('--zapisz'), recompute = flags.includes('--przelicz'), correction = flags.includes('--korekta')
    if (!existsSync(files[0])) throw new Error('Nie znaleziono pliku badania: ' + files[0])
    let study
    try {
        study = JSON.parse(readFileSync(files[0], 'utf8').replace(/^﻿/, ''))
    } catch {
        throw new Error('Plik badania nie jest poprawnym JSON: ' + files[0])
    }
    const name = basename(files[0], extname(files[0]))
    const rules = validateStudy(study)
    const registry = readRegistry(dir)
    const known = new Map(registry.map((event, i) => [event.hashReguly, { ...event, wpis: i + 1 }]))
    const seen = new Set()
    const status = rules.map(rule => {
        const hash = ruleHash(rule)
        const old = known.get(hash)
        const repeat = seen.has(hash)
        seen.add(hash)
        return { rule, hash, old: old ?? null, repeatInFile: repeat }
    })
    // Korekta: reguła już w rejestrze, a jej najnowszy wpis nie jest z bieżącej wersji protokołu (wpisy bez pola to v1).
    const needsCorrection = row => correction && row.old && !row.repeatInFile && (row.old.wersjaProtokolu ?? row.old.wynik?.wersjaProtokolu ?? 'v1') !== protocol.version
    const toCompute = status.filter(row => recompute || needsCorrection(row) || (!row.old && !row.repeatInFile))
    let evaluated = new Map()
    let base = { at: now.toISOString(), opis: study.opis, liczbaRegul: rules.length, protokol: protocol,
        progPlaceboOdkrycie: 100 * (1 - protocol.discoveryAlpha / rules.length), dane: {}, uwaga: caveat }
    if (toCompute.length) {
        const full = await evaluateStudy(study, { loadMarket, loadEarnings, fee, now, only: new Set(toCompute.map(row => row.rule.id)) })
        base = { ...full, wyniki: undefined }
        evaluated = new Map(full.wyniki.map(row => [row.id, row]))
    }
    const rows = status.map(row => {
        const fresh = evaluated.get(row.rule.id)
        if (needsCorrection(row) && fresh) {
            return { ...fresh, korekta: true, poprzedni: { wpis: row.old.wpis, at: row.old.at, badanie: row.old.badanie, id: row.old.id, werdykt: row.old.werdykt,
                wersjaProtokolu: row.old.wersjaProtokolu ?? row.old.wynik?.wersjaProtokolu ?? 'v1' } }
        }
        if ((row.old || row.repeatInFile) && !recompute) {
            const stored = row.old ?? null
            return { id: row.rule.id, hash: row.hash, regula: row.rule, duplikat: true, powtorzenieWPliku: row.repeatInFile && !row.old,
                wynikRejestr: stored ?? { at: now.toISOString(), badanie: name, wynik: null, werdykt: 'patrz wyżej' } }
        }
        return { ...fresh, duplikatPrzeliczony: Boolean(row.old) || row.repeatInFile }
    })
    const report = { ...base, badanie: name, wyniki: rows }
    const counted = rows.filter((row, i) => !row.duplikat && !status[i].old && !status[i].repeatInFile && row.werdykt !== 'nieokreślona')
    const corrected = rows.filter(row => row.korekta && row.werdykt !== 'nieokreślona')
    let resultFile = null
    if (persist) {
        if (counted.length || corrected.length) {
            const events = counted.map(row => ({ at: now.toISOString(), badanie: name, id: row.id, regula: row.regula, hashReguly: row.hash,
                wersjaProtokolu: protocol.version, wynik: shortResult(row), werdykt: row.werdykt }))
            for (const row of corrected) events.push({ at: now.toISOString(), badanie: name, id: row.id, regula: row.regula, hashReguly: row.hash,
                wersjaProtokolu: protocol.version, korekta: true, poprzedni: row.poprzedni, wynik: shortResult(row), werdykt: row.werdykt })
            appendRegistry(events, dir)
            const folder = join(dir, 'wzorce-badania', 'wyniki')
            mkdirSync(folder, { recursive: true })
            const day = now.toISOString().slice(0, 10)
            let target = join(folder, name + '-' + day + '.json')
            for (let k = 2; existsSync(target); k++) target = join(folder, name + '-' + day + '-' + k + '.json')
            atomicWrite(target, JSON.stringify(report, null, 2) + '\n')
            resultFile = target
        }
    }
    report.zapisano = persist ? { reguly: counted.length, korekty: corrected.length, plik: resultFile } : null
    if (outputJson) print(JSON.stringify(report, null, 2))
    else {
        printTable(report, print)
        if (persist) print(counted.length || corrected.length ? 'Zapisano w rejestrze: ' + counted.length + ' nowych reguł i ' + corrected.length + ' korekt; pełny wynik: ' + resultFile :
            'Nic nie dopisano do rejestru: żadna reguła nie jest nowa' + (correction ? ' i żadna nie wymaga korekty.' : '.'))
        else print('Bez --zapisz: nic nie dopisano do rejestru.')
        const summary = registrySummary(readRegistry(dir))
        print('Rejestr: przeżyło ' + summary.przezyly + ' z ' + summary.sprawdzone + ' sprawdzonych reguł.')
    }
    for (const row of rows) if (row.werdykt === 'nieokreślona') print('UWAGA ' + row.id + ': ' + row.niespelnione.join('; ') + '. Reguła nie trafia do rejestru.')
    return report
}

export function registryCommand(args, { dir = rootDir, print = console.log } = {}) {
    if (args.some(arg => arg !== '--json')) throw new Error(syntax)
    const events = readRegistry(dir)
    const summary = registrySummary(events)
    if (args.length) {
        print(JSON.stringify(summary, null, 2))
        return summary
    }
    print('Rejestr wzorców: sprawdzono ' + summary.sprawdzone + ' reguł, przeżyło ' + summary.przezyly + ' z ' + summary.sprawdzone + '.')
    print('Uwaga: przy wielu próbach część reguł przechodzi przypadkiem. Każda nowa reguła, także poprawka starej, zwiększa tę liczbę.')
    for (const event of summary.ostatnie) {
        print('  ' + event.at.slice(0, 10) + ' · ' + pad(event.badanie, 28) + pad(event.id, 30) + event.werdykt +
            (event.wynik?.niespelnione?.length ? ' — ' + event.wynik.niespelnione.length + ' niespełnionych warunków' : ''))
    }
    return summary
}

export async function wzorceCommand(args, options) {
    const [sub, ...rest] = args
    if (sub === 'test') return testCommand(rest, { ...options, fee: (await import('./papier.mjs')).cost })
    if (sub === 'rejestr') return registryCommand(rest, options)
    throw new Error(syntax)
}
