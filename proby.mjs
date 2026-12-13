import { randomUUID } from 'node:crypto'
import { relativeSnapshot } from './badanie.mjs'
import { borrowFraction, borrowRate, breakoutSide, directionalReturn, fillPrice, sides } from './kierunek.mjs'
import { nyDate, nextSession, regularOpen, sessionCutoff } from './sesje.mjs'

const trialSymbols = Object.freeze(['MU', 'SNDK', 'NBIS', 'META', 'MSFT', 'NVDA', 'AMD', 'AVGO', 'MRVL', 'INTC'])
const trialFee = 0.001
const weight = 0.05
const exposureLimit = weight * trialSymbols.length
const holdSessions = 5
const targets = { settled: 60, rejected: 15, sessions: 40, rejectedSessions: 10 }
const evidenceVersion = 2
// Kryteria rozstrzygnięcia są częścią wersji w łańcuchu hashy (trialSpec trafia do version).
const evaluationSpec = {
    draws: 10_000, seed: 20_261_120, generator: 'mulberry32',
    permutation: 'tasowanie etykiet accept/reject wśród ocenionych rozliczonych okazji w obrębie miesiąca kalendarzowego dnia sygnału; liczba odrzuceń w miesiącu stała',
    pValue: 'odsetek losowań z diff >= obserwowanej (jednostronnie)',
    version: evidenceVersion,
    minimum: 'co najmniej 2 przyjęte i 2 odrzucone do obliczenia statystyk opisowych',
    diff: 'średnia betaAdjusted przyjętych minus średnia odrzuconych',
    leaveOneOut: 'najmniejsze diff po usunięciu pojedynczej okazji',
    diffWithoutEarnings: 'diff bez okazji ze spansEarnings === true',
    brier: 'średnia (pPositive - y)^2, y = 1 gdy betaAdjusted > 0; odniesienie: stała prognoza = odsetek dodatnich nadwyżek wśród rozliczonych okazji A',
    verdict: "null dopóki nie ready; 'przewaga' gdy diff > 0 && pValue <= 0.10 && leaveOneOut.diff > 0, inaczej 'nie_wykazano'",
    ready: 'settled, rejected, sessions i rejectedSessions liczone tylko z rozliczonych, terminowo przyjętych lub odrzuconych okazji ze skończoną betą i nadwyżką osiągnęły targets oraz co najmniej 2 zostały przyjęte',
}
const settlementSpec = {
    freeze: 'ceny dostawcy (przed kosztami) obu nóg z jednego pobrania zamrażane w book.settlements przy pierwszym rozliczeniu okazji',
    revisions: 'odchylenie względne zamrożonej ceny od bieżącej świecy > 1e-6 jest odnotowywane w book.revisions i nie zmienia rozliczenia',
    dividends: 'dywidendy z datą ex w przedziale (dzień wejścia, dzień wyjścia] doliczane do wpływu z wyjścia, bez kosztu fee',
    earnings: 'spansEarnings: zgłoszenie 8-K pkt 2.02 po 16:00 NY dnia sygnału i nie później niż 16:00 NY dnia wyjścia; null gdy lista nieznana',
}
const authorSpec = {
    authors: "nowe oceny mają author 'ai'; wpis bez author w starszej księdze oznacza AI",
    perOpportunity: 'najwyżej jedna ocena AI na spółkę i sesję sygnału',
    timeliness: 'ocenę trzeba zapisać przed regularnym otwarciem następnej sesji',
}
const variantSpec = {
    rule: 'A: reguła cenowa, zawsze wchodzi',
    research: "B: wchodzi tylko po terminowej ocenie AI",
    sector: 'C: SMH w tych samych terminach i za tę samą kwotę co A',
}
const trialSpec = { name: 'Koszyk AI / SMH v3', symbols: trialSymbols, benchmark: 'SMH', holdSessions, weight, exposureLimit,
    probabilityTarget: 'Zwrot netto akcji minus beta63 × zwrot netto SMH powyżej zera',
    targets, evaluation: evaluationSpec, settlement: settlementSpec, assessments: authorSpec, variants: variantSpec }
function trialSpecFor(book) {
    if (!book.directionalFrom) return trialSpec
    return { ...trialSpec, name: 'Koszyk AI long/short v4', directionalFrom: book.directionalFrom,
        signal: 'Zamknięcie ponad maksimum albo poniżej minimum poprzedniej sesji; kierunek SMH jest kontekstem, nie warunkiem sygnału',
        borrow: { annualRate: borrowRate, dayCount: 365, basis: 'wartość otwarcia', dividends: 'short zwraca dywidendy' },
        probabilityTarget: 'Dodatnia nadwyżka netto po becie dla kierunku sygnału A',
        evaluation: { ...evaluationSpec,
            permutation: 'tasowanie w obrębie miesiąca i strony A; liczba odrzuceń w każdej grupie stała',
            diff: 'średnia nadwyżka w kierunku A przy wyborze A minus średnia przy wyborze gotówki; ruchy w przeciwną stronę poza tym porównaniem' },
        variants: { ...variantSpec,
            research: 'B wybiera long, short albo gotówkę',
            sector: 'C: transza SMH o kierunku, budżecie i terminach A' } }
}

const revisionTolerance = 1e-6
const sameBasisTolerance = 1e-3
const variants = [
    ['rule', 'A · Reguła cenowa'],
    ['research', 'B · Reguła + analiza'],
    ['sector', 'C · SMH przy dopasowanej ekspozycji'],
]
const authorOf = row => row.author ?? 'ai'
const maxModel = 60
const positive = value => Number.isFinite(value) && value > 0
const datePattern = /^\d{4}-\d{2}-\d{2}$/
const text = value => typeof value === 'string' && value.trim()
const url = value => {
    try { return new URL(value).protocol === 'https:' } catch { return false }
}

function newTrialBook(now) {
    const startedAt = now.toISOString()
    return { startedAt, expandedAt: startedAt, observations: [], assessments: [], forecasts: [], resolutions: [],
        settlements: [], revisions: [] }
}

function trialBars(data, now) {
    const cutoff = sessionCutoff(now)
    const byDate = symbol => new Map((data[symbol]?.bars ?? []).map(row => [row.date, row]))
    return {
        dates: [...new Set([...(data.SPY?.calendar ?? []), ...(data.SPY?.bars ?? []).map(row => row.date)])]
            .filter(day => regularOpen(day) <= +now).sort(),
        closed: new Set((data.SPY?.bars ?? []).filter(row => row.date <= cutoff).map(row => row.date)),
        quotes: new Map([...trialSymbols, 'SMH'].map(symbol => [symbol, byDate(symbol)])),
    }
}

const symbolOf = row => row.symbol ?? 'MU'
const trialKey = (date, symbol) => date + '/' + symbol
const rowKey = row => trialKey(row.date, symbolOf(row))
const firstDay = (book, symbol) => book.directionalFrom ??
    nyDate.format(new Date(symbol === 'MU' ? book.startedAt : book.expandedAt ?? book.startedAt))
const entryDirection = row => row.direction ?? (row.signal ? 'long' : null)

function selectInitialRules(book, dates, closed, now) {
    if (book.directionalFrom || book.observations.length || book.assessments.length || book.settlements?.length) return book
    const latest = dates.filter(day => closed.has(day)).at(-1)
    if (!latest) return book
    const eligible = +now < regularOpen(dates.find(day => day > latest) ?? nextSession(latest))
    const expanded = nyDate.format(new Date(book.expandedAt))
    const directionalFrom = eligible && latest >= expanded ? latest : nyDate.format(now)
    return { ...book, directionalFrom, directionalActivatedAt: now.toISOString() }
}

function observeTrials(book, data, now) {
    if (!book.expandedAt) book = { ...book, expandedAt: now.toISOString() }
    const { dates, closed, quotes } = trialBars(data, now)
    book = selectInitialRules(book, dates, closed, now)
    const existing = new Set(book.observations.map(rowKey))
    const sector = quotes.get('SMH')
    const fresh = []
    for (const symbol of trialSymbols) {
        const first = firstDay(book, symbol)
        const stock = quotes.get(symbol)
        for (let i = 1; i < dates.length; i++) {
            const day = dates[i]
            if (day < first || !closed.has(day) || existing.has(trialKey(day, symbol))) continue
            const prior = dates[i - 1]
            const close = stock.get(day)?.close, priorHigh = stock.get(prior)?.high, priorLow = stock.get(prior)?.low
            const sectorClose = sector.get(day)?.close, priorSectorClose = sector.get(prior)?.close
            if (![close, priorHigh, sectorClose, priorSectorClose].every(positive) || (book.directionalFrom && !positive(priorLow))) continue
            const common = dates.slice(Math.max(0, i - 63), i + 1).filter(date => stock.has(date) && sector.has(date))
            const beta63 = relativeSnapshot(common.map(date => stock.get(date)), common.map(date => sector.get(date)))?.beta63 ?? null
            const sectorChange = sectorClose / priorSectorClose - 1
            const direction = book.directionalFrom ? breakoutSide(close, priorHigh, priorLow, sectorChange) :
                close > priorHigh && sectorChange > 0 ? 'long' : null
            fresh.push({ symbol, date: day, beta63, observedAt: now.toISOString(), close, priorHigh, priorLow,
                sectorChange, direction, signal: Boolean(direction) })
        }
    }
    return fresh.length ? { ...book, observations: [...book.observations, ...fresh] } : book
}

function positionValues(held, variant, quotes, data, day, field, marks) {
    let gross = 0
    let value = 0
    for (const [symbol, { positions, row }] of held) {
        const position = positions[variant]
        if (!position) continue
        const instrument = variant === 'sector' ? 'SMH' : symbol
        const series = quotes.get(instrument)
        const frozenOpen = row.settlement?.[variant === 'sector' ? 'smhOpen' : 'stockOpen']
        const currentOpen = series.get(row.entry.day)?.open
        const rebase = positive(frozenOpen) && positive(currentOpen) ? frozenOpen / currentOpen : 1
        const mark = (marks?.[instrument] ?? series.get(day)[field]) * rebase
        const marketValue = position.quantity * mark
        gross += marketValue
        if (position.side === 'short') {
            const dividend = dividendsBetween(data[instrument]?.dividends, row.entry.day, day) * rebase
            value += position.budget + position.quantity * (position.entry - mark - dividend) -
                position.budget * borrowFraction(row.entry.day, day)
        } else {
            value += marketValue
        }
    }
    return { gross, value }
}

function actionOf(assessment, direction) {
    return assessment?.action ?? (assessment?.outcome === 'accept' ? direction : assessment?.outcome === 'reject' ? 'cash' : null)
}

function filterOf(action, direction) {
    if (!action) return null
    if (action === 'cash') return 'reject'
    return action === direction ? 'accept' : 'reverse'
}

const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length
const assessmentAt = row => Date.parse(row.assessment?.at)
const opensAt = row => Date.parse(row.nextOpen ?? row.entry?.at)

function dividendsBetween(dividends, entryDay, exitDay) {
    // Ex-date równa dniowi wejścia nie należy się kupującemu (wejście na otwarciu), data równa dniowi wyjścia tak.
    return (dividends ?? []).reduce((sum, row) =>
        row.date > entryDay && row.date <= exitDay && Number.isFinite(row.amount) && row.amount > 0 ? sum + row.amount : sum, 0)
}

function mulberry32(seed) {
    let state = seed >>> 0
    return () => {
        state = (state + 0x6D2B79F5) >>> 0
        let t = state
        t = Math.imul(t ^ (t >>> 15), t | 1)
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
    }
}

function filterEvidence(settled) {
    const eligible = settled.filter(row => {
        if (!['accept', 'reject'].includes(row.filter) || row.referenceOnly ||
            !Number.isFinite(row.beta63) || !Number.isFinite(row.excess?.betaAdjusted)) return false
        return authorOf(row.assessment ?? {}) === 'ai' && assessmentAt(row) < opensAt(row)
    })
    const rejected = eligible.filter(row => row.filter === 'reject')
    const evidence = {
        version: evidenceVersion, settled: eligible.length, accepted: eligible.length - rejected.length, rejected: rejected.length,
        sessions: new Set(eligible.map(row => row.date)).size,
        rejectedSessions: new Set(rejected.map(row => row.date)).size,
    }
    evidence.ready = evidence.accepted >= 2 && Object.entries(targets).every(([key, minimum]) => evidence[key] >= minimum)
    return { eligible, evidence }
}

function evaluateTrials(settled) {
    const { eligible, evidence } = filterEvidence(settled)
    const units = eligible
        .sort((a, b) => a.date.localeCompare(b.date) || a.symbol.localeCompare(b.symbol))
        .map(row => ({ symbol: row.symbol, date: row.date, value: row.excess.betaAdjusted, accepted: row.filter === 'accept',
            month: row.date.slice(0, 7) + '/' + entryDirection(row), earnings: row.spansEarnings === true, p: row.assessment?.pPositive }))
    const acceptedCount = units.filter(unit => unit.accepted).length
    const rejectedCount = units.length - acceptedCount
    if (acceptedCount < 2 || rejectedCount < 2) return null
    const gap = list => {
        const accepted = list.filter(unit => unit.accepted).map(unit => unit.value)
        const rejected = list.filter(unit => !unit.accepted).map(unit => unit.value)
        return accepted.length && rejected.length ? mean(accepted) - mean(rejected) : null
    }
    const diff = gap(units)

    const strata = new Map()
    for (const unit of units) {
        const stratum = strata.get(unit.month) ?? { values: [], rejects: 0 }
        stratum.values.push(unit.value)
        if (!unit.accepted) stratum.rejects++
        strata.set(unit.month, stratum)
    }
    const random = mulberry32(evaluationSpec.seed)
    let fixedRejected = 0
    const shuffled = []
    for (const { values, rejects } of strata.values()) {
        if (rejects === 0) continue
        if (rejects === values.length) fixedRejected += values.reduce((sum, value) => sum + value, 0)
        else shuffled.push({ values: [...values], rejects })
    }
    const total = units.reduce((sum, unit) => sum + unit.value, 0)
    let atLeast = 0
    for (let draw = 0; draw < evaluationSpec.draws; draw++) {
        let rejectedSum = fixedRejected
        for (const { values, rejects } of shuffled) {
            for (let j = 0; j < rejects; j++) {
                const k = j + Math.floor(random() * (values.length - j))
                const picked = values[k]
                values[k] = values[j]
                values[j] = picked
                rejectedSum += picked
            }
        }
        if ((total - rejectedSum) / acceptedCount - rejectedSum / rejectedCount >= diff - 1e-12) atLeast++
    }
    const pValue = atLeast / evaluationSpec.draws

    let leaveOneOut = null
    units.forEach((unit, i) => {
        const value = gap(units.filter((_, j) => j !== i))
        if (value !== null && (!leaveOneOut || value < leaveOneOut.diff)) {
            leaveOneOut = { diff: value, symbol: unit.symbol, date: unit.date, filter: unit.accepted ? 'accept' : 'reject' }
        }
    })

    const rated = units.filter(unit => Number.isFinite(unit.p))
    const outcome = unit => unit.value > 0 ? 1 : 0
    const everyExcess = settled.map(row => row.excess?.betaAdjusted).filter(Number.isFinite)
    const baseRate = everyExcess.length ? everyExcess.filter(value => value > 0).length / everyExcess.length : null
    const brier = rated.length ? mean(rated.map(unit => (unit.p - outcome(unit)) ** 2)) : null
    const brierReference = rated.length && baseRate !== null ? mean(rated.map(unit => (baseRate - outcome(unit)) ** 2)) : null
    const verdict = !evidence.ready ? null :
        diff > 0 && pValue <= 0.10 && leaveOneOut.diff > 0 ? 'przewaga' : 'nie_wykazano'
    return { evidenceVersion, accepted: acceptedCount, rejected: rejectedCount, diff, pValue, draws: evaluationSpec.draws,
        seed: evaluationSpec.seed, leaveOneOut, diffWithoutEarnings: gap(units.filter(unit => !unit.earnings)),
        brier, brierReference, brierSkill: brier !== null && brierReference > 0 ? 1 - brier / brierReference : null, verdict }
}

function progressFor(opportunities, { evaluate = false } = {}) {
    const signals = opportunities.filter(row => row.signal)
    const settled = signals.filter(row => row.phase === 'zamkniete')
    const accepted = settled.filter(row => row.filter === 'accept')
    const rejected = settled.filter(row => row.filter === 'reject')
    const averageExcess = rows => {
        const values = rows.map(row => row.excess?.betaAdjusted).filter(Number.isFinite)
        return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null
    }
    const sessions = new Set(settled.map(row => row.date)).size
    const rejectedSessions = new Set(rejected.map(row => row.date)).size
    const { evidence } = filterEvidence(settled)
    const late = row => row.filter === 'spoznione' || assessmentAt(row) >= opensAt(row)
    const brierErrors = settled.filter(row => ['accept','reject','reverse'].includes(row.filter) &&
        Number.isFinite(row.excess?.betaAdjusted) && Number.isFinite(row.assessment?.pPositive))
        .map(row => (row.assessment.pPositive - (row.excess.betaAdjusted > 0 ? 1 : 0)) ** 2)
    return {
        signals: signals.length,
        longs: signals.filter(row => entryDirection(row) === 'long').length,
        shorts: signals.filter(row => entryDirection(row) === 'short').length,
        reversed: settled.filter(row => row.filter === 'reverse').length,
        open: signals.filter(row => row.phase === 'otwarte').length,
        settled: settled.length,
        sessions,
        rejectedSessions,
        accepted: accepted.length,
        rejected: rejected.length,
        unreviewed: settled.filter(row => row.filter === 'brak_oceny' && !late(row)).length,
        late: settled.filter(late).length,
        acceptedUnfilled: accepted.filter(row => !(row.entry?.researchBudget > 0)).length,
        noBeta: settled.filter(row => !Number.isFinite(row.beta63) || !Number.isFinite(row.excess?.betaAdjusted)).length,
        withoutSnapshot: signals.filter(row => row.assessment && !row.assessment.snapshot).length,
        acceptedExcess: averageExcess(accepted),
        rejectedExcess: averageExcess(rejected),
        ready: evidence.ready,
        evidence,
        brierAi: brierErrors.length ? mean(brierErrors) : null,
        ...(evaluate ? { evaluation: evaluateTrials(settled) } : {}),
    }
}

// Porównuje zamrożone ceny z bieżącymi świecami; zwraca tylko nowe wpisy (czysta funkcja).
function findRevisions(book, quotes, now) {
    const last = new Map()
    for (const row of book.revisions ?? []) last.set(row.symbol + '/' + row.date + '/' + row.field, row.current)
    const fresh = []
    const emit = (settlement, field, frozen, current) => {
        const key = symbolOf(settlement) + '/' + settlement.date + '/' + field
        if (last.get(key) === current) return
        last.set(key, current)
        fresh.push({ symbol: symbolOf(settlement), date: settlement.date, field, frozen, current,
            ratio: current / frozen, at: now.toISOString() })
    }
    for (const settlement of book.settlements ?? []) {
        const stock = quotes.get(symbolOf(settlement)), sector = quotes.get('SMH')
        const current = { stockOpen: stock?.get(settlement.entryDay)?.open, stockClose: stock?.get(settlement.exitDay)?.close,
            smhOpen: sector?.get(settlement.entryDay)?.open, smhClose: sector?.get(settlement.exitDay)?.close }
        const ratio = field => current[field] / settlement[field]
        const same = (a, b) => Math.abs(ratio(a) / ratio(b) - 1) < sameBasisTolerance
        let changed = Object.keys(current).filter(field => positive(current[field]) && positive(settlement[field]) &&
            Math.abs(current[field] / settlement[field] - 1) > revisionTolerance)
        const has = (...fields) => fields.every(field => changed.includes(field))
        const drop = (...fields) => { changed = changed.filter(field => !fields.includes(field)) }
        if (changed.length === 4 && changed.every(field => same(field, 'stockOpen'))) {
            emit(settlement, 'podstawa', settlement.stockOpen, current.stockOpen)
            continue
        }
        // Split spółki zmienia tylko jej dwie ceny, split SMH tylko dwie ceny funduszu.
        if (has('stockOpen', 'stockClose') && same('stockOpen', 'stockClose')) {
            emit(settlement, 'podstawa', settlement.stockOpen, current.stockOpen)
            drop('stockOpen', 'stockClose')
        }
        if (has('smhOpen', 'smhClose') && same('smhOpen', 'smhClose')) {
            emit(settlement, 'podstawa_smh', settlement.smhOpen, current.smhOpen)
            drop('smhOpen', 'smhClose')
        }
        for (const field of changed) emit(settlement, field, settlement[field], current[field])
    }
    return fresh
}

function simulateTrials(book, data, startingCash, fee, now = new Date(), { previewDay, previewMarks = [], openingFilterFrom } = {}) {
    const { dates, closed, quotes } = trialBars(data, now)
    const first = nyDate.format(new Date(book.startedAt))
    const expanded = nyDate.format(new Date(book.expandedAt ?? book.startedAt))
    const datesSet = new Set(dates)
    const assessments = new Map(book.assessments.filter(row => authorOf(row) === 'ai').map(row => [rowKey(row), row]))
    const status = new Map(book.observations.map(row => [rowKey(row), {
        ...row, symbol: symbolOf(row), direction: entryDirection(row), phase: row.signal ? 'oczekuje' : 'bez_sygnalu',
        assessment: assessments.get(rowKey(row)) ?? null,
        nextOpen: null, referenceOnly: false,
    }]))
    // Stare księgi nie mają settlements i revisions; brak oznacza pustą listę.
    const settlements = new Map((book.settlements ?? []).map(row => [rowKey(row), row]))
    const unfrozen = []
    const states = Object.fromEntries(variants.map(([id]) => [id, {
        cash: startingCash, traded: 0, completed: 0, peak: startingCash, drawdown: 0, value: startingCash, maxExposure: 0,
    }]))
    const curve = []
    const held = new Map()
    let waitingFor = null
    let waitingForSymbols = []
    let preview = null
    let previewCurve = []

    for (let i = 1; i < dates.length; i++) {
        const day = dates[i]
        if (day < first) continue
        const prior = dates[i - 1]
        const opening = regularOpen(day)
        const entries = []
        for (const symbol of trialSymbols) {
            const row = status.get(trialKey(prior, symbol))
            if (!row?.signal) continue
            row.nextOpen = new Date(opening).toISOString()
            row.referenceOnly = Date.parse(row.observedAt) >= opening
            row.phase = held.has(symbol) ? 'nakladanie' : 'oczekuje_danych'
            if (row.phase === 'oczekuje_danych') entries.push(row)
        }
        const previewing = day === previewDay
        if (!closed.has(day) && !previewing) break
        const needed = new Set([...held.keys(), ...entries.map(row => row.symbol)])
        if (needed.size) needed.add('SMH')
        waitingForSymbols = [...needed].filter(symbol => {
            const bar = quotes.get(symbol).get(day)
            return !positive(bar?.open) || !positive(bar?.close)
        })
        if (waitingForSymbols.length) {
            waitingFor = day
            break
        }

        if (openingFilterFrom && day >= openingFilterFrom) {
            for (let j = entries.length - 1; j >= 0; j--) {
                const row = entries[j]
                const level = row.direction === 'short' ? row.priorLow : row.priorHigh
                const price = quotes.get(row.symbol).get(day).open
                if (positive(level) && (row.direction === 'short' ? price < level : price > level)) continue
                row.phase = 'filtr_otwarcia'
                entries.splice(j, 1)
            }
        }
        for (const row of entries) {
            const timely = assessment => assessment && Date.parse(assessment.at) < opening ?
                actionOf(assessment, row.direction) : null
            const research = timely(row.assessment)
            row.actions = { rule: row.direction, sector: row.direction, research }
            row.filter = filterOf(research, row.direction) ?? (row.referenceOnly ? 'spoznione' : 'brak_oceny')
        }
        const allocation = (id, count) => {
            if (!count) return 0
            const { gross, value } = positionValues(held, id, quotes, data, day, 'open')
            const equity = states[id].cash + value
            return Math.max(0, Math.min(equity * weight, states[id].cash / count,
                (equity * exposureLimit - gross) / count))
        }
        const commonBudget = Math.min(allocation('rule', entries.length), allocation('sector', entries.length))
        const accepted = entries.filter(row => sides.includes(row.actions.research)).length
        const researchBudget = Math.min(commonBudget, allocation('research', accepted))
        const benchmark = quotes.get('SMH').get(day)
        for (const row of entries) {
            const isLegacy = prior < expanded
            if (!isLegacy && commonBudget <= 0) {
                row.phase = 'limit_ekspozycji'
                continue
            }
            row.phase = 'otwarte'
            const stock = quotes.get(row.symbol).get(day)
            // Rozliczona okazja wchodzi po zamrożonych cenach dostawcy, otwarta po bieżących.
            row.settlement = settlements.get(rowKey(row)) ?? null
            row.frozen = Boolean(row.settlement)
            const stockOpen = row.settlement?.stockOpen ?? stock.open
            const smhOpen = row.settlement?.smhOpen ?? benchmark.open
            row.entry = { day, at: row.nextOpen, stock: fillPrice(stockOpen, row.direction, 'entry', fee),
                smh: fillPrice(smhOpen, row.direction, 'entry', fee),
                budget: isLegacy ? states.rule.cash * weight : commonBudget,
                researchBudget: sides.includes(row.actions.research) ? (isLegacy ? states.research.cash * weight : researchBudget) : null }
            const positions = {}
            for (const [id] of variants) {
                const side = row.actions[id]
                if (!sides.includes(side)) continue
                const account = states[id]
                const budget = id === 'research' ? row.entry.researchBudget : isLegacy ? account.cash * weight : commonBudget
                if (budget <= 0) continue
                const open = id === 'sector' ? smhOpen : stockOpen
                const entry = fillPrice(open, side, 'entry', fee)
                const quantity = budget / (side === 'short' ? open : entry)
                positions[id] = { budget, quantity, side, open, entry }
                account.cash -= budget
                account.traded++
            }
            held.set(row.symbol, { row, session: i, positions })
        }

        for (const [id] of variants) {
            const { gross, value } = positionValues(held, id, quotes, data, day, 'open')
            const equity = states[id].cash + value
            const fraction = equity > 0 ? gross / equity : 0
            states[id].maxExposure = Math.max(states[id].maxExposure, fraction)
        }
        if (previewing) {
            const markedEquity = (id, marks) =>
                states[id].cash + positionValues(held, id, quotes, data, day, 'close', marks).value
            previewCurve = previewMarks.map(({ at, prices }) => ({
                at, ...Object.fromEntries(variants.map(([id]) => [id, markedEquity(id, prices)])),
            }))
            preview = variants.map(([id, name]) => {
                const account = states[id]
                const equity = markedEquity(id)
                return { id, name, equity, change: equity / startingCash - 1, trades: account.traded, completed: account.completed }
            })
            break
        }
        for (const [symbol, { row, session, positions }] of held) {
            if (i - session + 1 < holdSessions) continue
            row.phase = 'zamkniete'
            const frozen = row.settlement
            const stockClose = frozen?.stockClose ?? quotes.get(symbol).get(day).close
            const smhClose = frozen?.smhClose ?? benchmark.close
            const finite = value => Number.isFinite(value) ? value : 0
            const stockDividends = frozen ? finite(frozen.stockDividends) : dividendsBetween(data[symbol]?.dividends, row.entry.day, day)
            const smhDividends = frozen ? finite(frozen.smhDividends) : dividendsBetween(data.SMH?.dividends, row.entry.day, day)
            row.exit = { day, stock: fillPrice(stockClose, row.direction, 'exit', fee),
                smh: fillPrice(smhClose, row.direction, 'exit', fee), stockDividends, smhDividends }
            row.spansEarnings = frozen?.spansEarnings ?? null
            if (!frozen) {
                unfrozen.push({ symbol, date: row.date, entryDay: row.entry.day, exitDay: day,
                    stockOpen: quotes.get(symbol).get(row.entry.day).open, stockClose,
                    smhOpen: quotes.get('SMH').get(row.entry.day).open, smhClose, stockDividends, smhDividends })
            }
            const borrow = borrowFraction(row.entry.day, day)
            const returns = {}
            for (const [id, position] of Object.entries(positions)) {
                const close = id === 'sector' ? smhClose : stockClose
                const dividend = id === 'sector' ? smhDividends : stockDividends
                const net = directionalReturn(position.side, position.open, close, fee, dividend,
                    position.side === 'short' ? borrow : 0)
                returns[id] = net
                states[id].cash += position.budget * (1 + net)
                states[id].completed++
            }
            const { rule: stockNet, sector: smhNet } = returns
            row.excess = { stockNet, smhNet,
                betaAdjusted: Number.isFinite(row.beta63) ? stockNet - row.beta63 * smhNet : null }
            row.agentReturns = { research: returns.research ?? null }
            held.delete(symbol)
        }
        const point = { date: day }
        for (const [id] of variants) {
            const account = states[id]
            account.value = account.cash + positionValues(held, id, quotes, data, day, 'close').value
            account.peak = Math.max(account.peak, account.value)
            account.drawdown = Math.min(account.drawdown, account.value / account.peak - 1)
            point[id] = account.value
        }
        curve.push(point)
    }

    for (const row of status.values()) {
        if (row.phase !== 'oczekuje') continue
        if (!datesSet.has(row.date) || waitingFor && row.date >= waitingFor) row.phase = 'oczekuje_danych'
        else if (held.has(row.symbol) && row.date === curve.at(-1)?.date) row.phase = 'nakladanie'
    }
    const gapsBySymbol = Object.fromEntries(trialSymbols.map(symbol => {
        const start = firstDay(book, symbol)
        return [symbol, dates.filter(day => day >= start && closed.has(day) && !status.has(trialKey(day, symbol))).length]
    }))
    const missingSymbols = trialSymbols.filter(symbol => !data[symbol])
    const opportunities = [...status.values()].sort((a,b) => b.date.localeCompare(a.date) || a.symbol.localeCompare(b.symbol))
    const results = new Map(book.resolutions.map(row => [row.forecastId, row]))
    const added = findRevisions(book, quotes, now)
    const revisionList = [...(book.revisions ?? []), ...added]
    return {
        startedAt: book.startedAt, directional: Boolean(book.directionalFrom), directionalFrom: book.directionalFrom ?? null, expandedAt: book.expandedAt ?? book.startedAt, startingCash, symbols: trialSymbols,
        weight, exposureLimit, holdSessions, waitingFor, waitingForSymbols, missingSymbols, targets,
        gaps: Object.values(gapsBySymbol).reduce((sum, n) => sum + n, 0),
        hasPrices: Boolean(data.SPY && data.SMH && missingSymbols.length < trialSymbols.length),
        progress: progressFor(opportunities, { evaluate: true }),
        bySymbol: trialSymbols.map(symbol => ({
            symbol, gaps: gapsBySymbol[symbol], ...progressFor(opportunities.filter(row => row.symbol === symbol)),
        })),
        variants: variants.map(([id, name]) => ({
            id, name, equity: states[id].value, cash: states[id].cash, trades: states[id].traded,
            completed: states[id].completed, drawdown: states[id].drawdown, maxExposure: states[id].maxExposure,
            change: states[id].value / startingCash - 1,
        })),
        curve, opportunities, unfrozen,
        ...(preview ? { preview, previewCurve } : {}),
        settlements: (book.settlements ?? []).length,
        revisions: { count: revisionList.length, list: revisionList, added },
        forecasts: book.forecasts.map(row => {
            const actual = results.get(row.id) ?? null
            return { ...row, actual, error: actual ? Math.abs(actual.value - row.estimate) : null,
                consensusError: actual && row.consensus ? Math.abs(actual.value - row.consensus.value) : null,
                withinRange: actual ? actual.value >= row.low && actual.value <= row.high : null,
            }
        }).reverse(),
    }
}

// Czy zgłoszenie wyników wypada po zamknięciu dnia sygnału (16:00 NY) i nie później niż zamknięcie dnia wyjścia.
// releases === null oznacza listę nieznaną, wynik null.
function spansEarnings(releases, signalDay, exitDay) {
    if (!Array.isArray(releases)) return null
    const close = day => regularOpen(day) + 390 * 60_000
    return releases.some(time => Date.parse(time) > close(signalDay) && Date.parse(time) <= close(exitDay))
}

function registerAssessment(book, input, data, now, startingCash, fee, findSnapshot = () => null) {
    const inputs = Array.isArray(input) ? input : [input]
    const state = simulateTrials(book, data, startingCash, fee, now)
    const usable = new Map(state.opportunities.filter(row => row.signal && row.phase === 'oczekuje' && !row.nextOpen).map(row => [rowKey(row), row]))
    const keys = new Set(book.assessments.filter(row => authorOf(row) === 'ai').map(rowKey))
    if (!inputs.length || inputs.length > trialSymbols.length || !state.hasPrices || state.waitingFor) {
        throw new Error('Do oceny wymagane są potwierdzone okazje i pełne ceny otwartych pozycji.')
    }
    const newRows = inputs.map(item => {
        const symbol = item?.symbol ?? 'MU'
        if (item?.author !== 'ai') throw new Error('Ocena wymaga author równemu ai.')
        if (item.model !== undefined && (!text(item.model) || item.model.trim().length > maxModel)) {
            throw new Error(symbol + ' ' + item.date + " · model to krótki napis (do 60 znaków) i dotyczy tylko author 'ai'.")
        }
        if (!trialSymbols.includes(symbol) || !datePattern.test(item?.date ?? '') ||
            !Number.isFinite(item.pPositive) || item.pPositive < 0 || item.pPositive > 1 ||
            !text(item.reason) || !Array.isArray(item.sources) || !item.sources.length || !item.sources.every(url)) {
            throw new Error('Ocena wymaga tickera z koszyka, daty, author, pPositive od 0 do 1, uzasadnienia i linków HTTPS.')
        }
        const key = trialKey(item.date, symbol)
        const row = usable.get(key)
        if (!row) throw new Error(symbol + ' ' + item.date + ' · ocena wymaga sygnału przed następnym otwarciem.')
        const action = actionOf(item, row.direction)
        const outcome = filterOf(action, row.direction)
        if (![...sides, 'cash'].includes(action) || (!state.directional && outcome === 'reverse') ||
            (item.action !== undefined && item.outcome !== undefined && item.outcome !== outcome)) {
            throw new Error(symbol + ' ' + item.date + ' · wybierz action long, short lub cash zgodnie z wersją próby.')
        }
        if (keys.has(key)) throw new Error(symbol + ' ' + item.date + ' · okazja ma już ocenę AI.')
        keys.add(key)
        return { symbol, date: item.date, author: 'ai',
            ...(item.model === undefined ? {} : { model: item.model.trim() }),
            action, outcome, pPositive: item.pPositive,
            reason: item.reason.trim(), sources: item.sources, at: now.toISOString(),
            snapshot: findSnapshot(symbol, now) ?? null }
    })
    return { ...book, assessments: [...book.assessments, ...newRows] }
}

function addForecast(book, input, now) {
    const due = Date.parse(input?.dueAt)
    if (!/^[A-Z0-9][A-Z0-9.-]{0,12}$/.test(input?.symbol ?? '') ||
        !text(input.metric) || !text(input.period) || !text(input.unit) ||
        ![input.low, input.estimate, input.high].every(Number.isFinite) ||
        input.low > input.estimate || input.estimate > input.high ||
        !Number.isFinite(due) || due <= +now ||
        (input.symbol === 'MU' && (!text(input.thesis?.hbm) || !text(input.thesis?.nand))) ||
        !text(input.reason) || !Array.isArray(input.sources) || !input.sources.length || !input.sources.every(url)) {
        throw new Error('Prognoza wymaga spółki, miary, okresu, jednostki, przedziału, terminu i źródeł. Dla MU dodaj założenia HBM i NAND.')
    }
    if (input.consensus && (!Number.isFinite(input.consensus.value) ||
        !Number.isFinite(Date.parse(input.consensus.at)) || Date.parse(input.consensus.at) > +now || !url(input.consensus.source))) {
        throw new Error('Konsensus wymaga wartości, czasu odczytu i adresu HTTPS.')
    }
    if (book.forecasts.some(row => row.symbol === input.symbol && row.metric === input.metric && row.period === input.period)) {
        throw new Error('Prognoza tej miary i okresu została już zapisana.')
    }
    const { symbol, metric, period, unit, low, estimate, high, thesis, reason, sources } = input
    return { ...book, forecasts: [...book.forecasts, {
        id: randomUUID(), at: now.toISOString(), symbol, metric, period, unit, low, estimate, high,
        dueAt: new Date(due).toISOString(), consensus: input.consensus ?? null, thesis: thesis ?? null,
        reason, sources,
    }] }
}

function resolveForecast(book, input, now) {
    const forecast = book.forecasts.find(row => row.id === input?.id)
    if (!forecast || !Number.isFinite(input.value) || !url(input.source)) {
        throw new Error('Rozliczenie wymaga ID prognozy, wyniku i adresu HTTPS.')
    }
    if (Date.parse(forecast.dueAt) > +now) throw new Error('Termin prognozy jeszcze nie minął.')
    if (book.resolutions.some(row => row.forecastId === input.id)) throw new Error('Ta prognoza ma już wynik.')
    return { ...book, resolutions: [...book.resolutions, {
        forecastId: input.id, value: input.value, source: input.source, at: now.toISOString(),
    }] }
}

// Saved snapshots from before A/B/C-only mode remain readable without the retired experiment fields.
function trialVersionView(version) {
    return version ? { ...version, variants: trialSpecFor(version).variants, assessments: authorSpec } : null
}

function trialView(saved) {
    if (!saved) return saved
    const historicalProgress = (progress, opportunities) => {
        if (!progress || progress.evidence) return progress
        const { evidence } = filterEvidence(opportunities.filter(row => row.signal && row.phase === 'zamkniete'))
        return { ...progress, evidence, ready: evidence.ready }
    }
    if (!saved.variants?.some(row => row.id === 'override')) {
        if (!saved.opportunities || saved.progress?.evidence) return saved
        return { ...saved, progress: historicalProgress(saved.progress, saved.opportunities),
            bySymbol: saved.bySymbol?.map(row => historicalProgress(row, saved.opportunities.filter(other => other.symbol === row.symbol))) }
    }
    const flags = ({ owner, brierOwner, evaluationPlus, ...rest }) => rest
    const rows = saved.opportunities.map(({ ownerAssessment, ownerFilter, plusFilter, actions, entry, agentReturns, ...row }) => ({
        ...row,
        ...(actions ? { actions: { rule: actions.rule, research: actions.research, sector: actions.sector } } : {}),
        ...(entry ? { entry: { day: entry.day, at: entry.at, stock: entry.stock, smh: entry.smh,
            budget: entry.budget, researchBudget: entry.researchBudget } } : {}),
        ...(agentReturns ? { agentReturns: { research: agentReturns.research } } : {}),
    }))
    return { ...saved, variants: saved.variants.filter(row => row.id !== 'override'),
        curve: saved.curve.map(({ override, ...row }) => row),
        progress: historicalProgress(flags(saved.progress), rows),
        bySymbol: saved.bySymbol.map(row => historicalProgress(flags(row), rows.filter(other => other.symbol === row.symbol))), opportunities: rows,
        audit: saved.audit ? { ...saved.audit, version: trialVersionView(saved.audit.version) } : saved.audit }
}

export { trialFee, trialSpec, trialSpecFor, trialVersionView, trialView, trialSymbols, newTrialBook, observeTrials, simulateTrials, registerAssessment, addForecast, resolveForecast,
    evaluateTrials, findRevisions, trialBars, spansEarnings }
