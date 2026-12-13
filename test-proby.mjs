import assert from 'node:assert/strict'
import { newTrialBook, simulateTrials, trialSpecFor, trialSymbols, trialView } from './proby.mjs'
import { closeSession, scheduleDays } from './portfel-intraday.mjs'
import { regularOpen } from './sesje.mjs'

const days = scheduleDays('2027-03-19')
const dates = ['2026-11-20', ...days.slice(0, 66)]
const iso = time => new Date(time).toISOString()
const now = new Date(closeSession(dates.at(-1)) + 2 * 60 * 60_000)

function run(configure) {
    const book = newTrialBook(new Date(regularOpen(days[0]) - 30 * 60_000))
    book.directionalFrom = days[0]
    const data = Object.fromEntries([...trialSymbols, 'SMH', 'SPY'].map(symbol => [symbol, {
        calendar: dates, bars: dates.map(date => ({date, open:100, close:100, high:100, low:100, volume:5000})),
    }]))
    for (let i = 0; i < 60; i++) {
        const symbol = trialSymbols[i % trialSymbols.length], date = days[i]
        const at = iso(closeSession(date) + 60_000)
        const signal = {symbol, date, direction:'long', signal:true, beta63:1, observedAt:at}
        const assessment = {symbol, date, action:i % 4 === 1 ? 'long' : 'cash', author:'ai', pPositive:0.5, at}
        const reviewed = configure(i, signal, assessment)
        const close = assessment.action === 'long' ? 105 : 98
        const candle = data[symbol].bars.find(row => row.date === days[i + 5])
        Object.assign(candle, {close, high:Math.max(close, 100), low:Math.min(close, 100)})
        book.observations.push(signal)
        if (reviewed) book.assessments.push(assessment)
    }
    const before = JSON.stringify(book)
    const trials = simulateTrials(book, data, 10_000, 0.001, now)
    assert.equal(JSON.stringify(book), before)
    assert.equal(trialSpecFor(book).name, 'Koszyk AI long/short v4')
    assert.equal(trialSpecFor(book).evaluation.version, 2)
    return trials
}

const sparse = run((i, signal, assessment) => {
    assessment.action = [2, 9].includes(i) ? 'long' : 'cash'
    return i < 17
})
assert.equal(sparse.progress.settled, 60)
assert.equal(sparse.progress.unreviewed, 43)
assert.equal(sparse.progress.ready, false)
assert.equal(sparse.progress.evaluation.verdict, null)
assert.deepEqual(sparse.progress.evidence, {version:2, settled:17, accepted:2, rejected:15, sessions:17, rejectedSessions:15, ready:false})
console.log('A/B/C: 60 rozliczeń, 17 ocen z betą (2 przyjęcia, 15 odrzuceń), 43 bez oceny. Brak werdyktu.')

const complete = run(() => true).progress
assert.deepEqual(complete.evidence, {version:2, settled:60, accepted:15, rejected:45, sessions:60, rejectedSessions:45, ready:true})
assert.equal(complete.evaluation.verdict, 'przewaga')

const excluded = run((i, signal, assessment) => {
    if (i === 0) signal.beta63 = null
    if (i === 1) assessment.at = iso(regularOpen(days[2]))
    if (i === 2) assessment.action = 'short'
    if (i === 3) signal.observedAt = iso(regularOpen(days[4]))
    return true
}).progress
assert.equal(excluded.settled, 60)
assert.equal(excluded.evidence.settled, 56)
assert.equal(excluded.evidence.rejected, 42)
assert.equal(excluded.evidence.accepted, 14)
assert.equal(excluded.late, 1)
assert.equal(excluded.noBeta, 1)
assert.equal(excluded.reversed, 1)
assert.equal(excluded.evaluation.verdict, null)

const legacySnapshot = structuredClone(sparse)
delete legacySnapshot.progress.evidence
legacySnapshot.progress.ready = true
legacySnapshot.progress.evaluation.verdict = 'przewaga'
for (const row of legacySnapshot.bySymbol) delete row.evidence
const legacyBefore = JSON.stringify(legacySnapshot)
const display = trialView(legacySnapshot)
assert.equal(JSON.stringify(legacySnapshot), legacyBefore)
assert.deepEqual(display.progress.evidence, sparse.progress.evidence)
assert.equal(display.progress.evaluation.verdict, 'przewaga')
assert.equal(display.bySymbol.reduce((n, row) => n + row.evidence.settled, 0), 17)
console.log('A/B/C: pełna próba wciąż rozstrzyga, a widok zachowuje historyczny werdykt bez zmiany zapisanej migawki.')
