import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { openRetailTrial } from './intraday-detal-proba.mjs'
import { parseIsolatedOutput } from './intraday-model-izolacja.mjs'
import { regularOpen, regularClose } from './sesje.mjs'

const minute = 60_000
const day = '2026-11-23'
const previousDay = '2026-11-20'
const baselineDay = '2026-11-19'
const openMs = regularOpen(day)
const preopen = openMs - 15 * minute
const asOf = new Date(regularClose(previousDay)).toISOString()
const observedAt = new Date(regularClose(previousDay) + 30 * minute).toISOString()
const probabilities = { control: 0.2, data: 0.7, simulation: 0.8 }
const answer = ({ model, reasoningEffort, arm }, p = probabilities[arm]) => ({ model, reasoningEffort, reply: { p }, thread: 'test-' + arm })

function fixture(t, invoke = async request => answer(request)) {
    const directory = mkdtempSync(join(tmpdir(), 'retail-trial-test-'))
    t.after(() => rmSync(directory, { recursive: true, force: true }))
    let at = preopen
    const createTrial = (dispatcher = invoke) => openRetailTrial(directory, { invoke: dispatcher, clock: () => at })
    const input = {
        day, previousDay, baselineDay, openMs, now: preopen,
        observation: { source: 'fidelity', symbol: 'MU', metric: 'orders', status: 'ok', sessionDate: previousDay,
            buyPct: 200 / 3, asOf, observedAt },
        history: {
            MU: [{ date: baselineDay, close: 100 }, { date: previousDay, close: 95 }],
            SMH: [{ date: baselineDay, close: 200 }, { date: previousDay, close: 204 }],
        },
        splits: { MU: [], SMH: [] },
        packets: {
            base: { index: { asOf, close: 204 }, company: { symbol: 'MU', close: 95 } },
            retail: { posts: [{ publishedAt: observedAt, text: 'Przykładowa obserwacja' }] },
            simulation: { groups: ['day traders', 'ETF'] },
        },
    }
    return { directory, trial: createTrial(), createTrial, input, moveClock: next => { at = next } }
}

function candles(initial, last) {
    return Array.from({ length: 12 }, (_, i) => {
        const open = initial + (last - initial) * i / 12
        const close = initial + (last - initial) * (i + 1) / 12
        return { at: openMs + i * 5 * minute, open, close, high: Math.max(open, close), low: Math.min(open, close), volume: 100 }
    })
}

function quotes(muClose = 99, smhClose = 202) {
    return { MU: { byDay: { [day]: candles(100, muClose) }, splits: {} },
        SMH: { byDay: { [day]: candles(200, smhClose) }, splits: {} } }
}

function packet(prompt) {
    return JSON.parse(prompt.slice(prompt.indexOf('\n') + 1))
}

test('reserves one prospectively selected case and starts three independent calls with a common cutoff', async t => {
    const calls = []
    const { trial, input, moveClock, createTrial } = fixture(t, request =>
        new Promise(resolve => calls.push({ request, resolve })))
    assert.equal(trial.summary().commonCases, 0)
    assert.equal(trial.summary().brier.control, null)
    const work = trial.review(input)
    assert.deepEqual(calls.map(row => row.request.arm), ['control', 'data', 'simulation'])
    assert.ok(calls.every(({ request }) => request.model === 'gpt-6.2-sol' && request.reasoningEffort === 'xhigh' &&
        request.tools === false && request.cutoff === preopen))
    const [control, data, simulation] = calls.map(({ request }) => packet(request.prompt))
    assert.deepEqual(control, { day, asOf: new Date(preopen).toISOString(), market: input.packets.base })
    assert.deepEqual(control.market, data.market)
    assert.deepEqual(data.market, simulation.market)
    assert.deepEqual(simulation.retail, data.retail)
    assert.equal(data.retail.fidelity.buyPct, 200 / 3)
    assert.equal(data.retail.fidelity.metric, 'orders')
    assert.deepEqual(simulation.groups, input.packets.simulation)
    assert.deepEqual(trial.pendingDays(), [day])
    assert.equal((await createTrial().review(input)).arms.control.status, 'pending')
    assert.equal(calls.length, 3)

    for (const { request, resolve } of calls) resolve(answer(request))
    const reviewed = await work
    assert.equal(reviewed.status, 'eligible')
    assert.equal(reviewed.arms.control.status, 'ok')
    assert.equal(reviewed.arms.control.model, 'gpt-6.2-sol')
    assert.ok(reviewed.arms.control.committedAt < openMs)

    const end = openMs + 60 * minute
    moveClock(end)
    assert.equal(trial.settle({ day, now: end - 1, source: quotes() }).status, 'awaiting-hour')
    const missing = quotes()
    missing.MU.byDay[day].splice(3, 1)
    assert.deepEqual(trial.settle({ day, now: end, source: missing }).symbols, ['MU'])
    const duplicate = quotes()
    duplicate.SMH.byDay[day].splice(2, 0, duplicate.SMH.byDay[day][2])
    assert.equal(trial.settle({ day, now: end, source: duplicate }).status, 'missing-prices')
    assert.equal(trial.summary().pendingOutcome, 1)
    const result = trial.settle({ day, now: end, source: quotes() })
    assert.equal(result.event, 1)
    assert.deepEqual(result.prices, { MU: { open: 100, close: 99 }, SMH: { open: 200, close: 202 } })
    assert.ok(Math.abs(result.muReturn + 0.01) < 1e-12)
    assert.ok(Math.abs(result.smhReturn - 0.01) < 1e-12)
    assert.deepEqual(createTrial().settle({ day, now: end + 1, source: quotes(110) }), result)
    assert.deepEqual(trial.pendingDays(), [])
    const summary = createTrial().summary()
    assert.equal(summary.commonCases, 1)
    assert.deepEqual(summary.missingArms, { control: 0, data: 0, simulation: 0 })
    assert.ok(Math.abs(summary.brier.control - 0.64) < 1e-12)
    assert.ok(Math.abs(summary.brier.data - 0.09) < 1e-12)
    assert.ok(Math.abs(summary.brier.simulation - 0.04) < 1e-12)
    assert.ok(Math.abs(summary.improvement.simulationVsData - 0.05) < 1e-12)
    assert.equal(calls.length, 3)
})

test('a control call receives the same input when the same market package does not qualify', async t => {
    const qualifying = []
    const other = []
    const setup = fixture(t, async request => { qualifying.push(request); return answer(request) })
    const comparison = fixture(t, async request => { other.push(request); return answer(request) })
    await setup.trial.review(setup.input)
    comparison.input.observation.buyPct = 66.66666666666666
    const result = await comparison.trial.review(comparison.input)
    assert.equal(result.status, 'not-eligible')
    assert.equal(other.length, 1)
    assert.equal(other[0].prompt, qualifying[0].prompt)
    assert.equal(result.arms.data.status, 'not-planned')
    assert.equal(comparison.trial.summary().notEligible, 1)
    assert.equal(comparison.trial.summary().controlAllSessions.ok, 1)
    assert.deepEqual(comparison.trial.summary().brier, { control: null, data: null, simulation: null })
})

test('Fidelity observation requires exact session, finalized orders, and pre-cutoff availability', async t => {
    const calls = []
    const { trial, input } = fixture(t, async request => { calls.push(request); return answer(request) })
    for (const patch of [{ metric: 'usd' }, { buyPct: '80' }, { buyPct: 101 }, { buyPct: -1 },
        { status: 'stale' }, { sessionDate: baselineDay }, { observedAt: new Date(preopen + 1).toISOString() },
        { asOf: new Date(regularClose(previousDay) - 1).toISOString() },
        { asOf: new Date(preopen - minute).toISOString(), observedAt: new Date(preopen).toISOString() },
        { observedAt: new Date(regularClose(previousDay) - 1).toISOString() }]) {
        const skipped = await trial.review({ ...input, observation: { ...input.observation, ...patch } })
        assert.equal(skipped.status, 'waiting-input', JSON.stringify(patch))
    }
    assert.equal(trial.summary().sessions, 0)
    assert.equal(calls.length, 0)
    const result = await trial.review({ ...input, observation: null, freezeMissing: true })
    assert.equal(result.status, 'unknown')
    assert.equal(calls.length, 1)
    assert.equal((await trial.review(input)).status, 'unknown')
    assert.equal(trial.summary().unknown, 1)
})

test('daily prices must align on both specified sessions and use a comparable basis', async t => {
    const { trial, input } = fixture(t)
    const { history } = input
    const invalid = [
        [{ ...input, history: { ...history, SMH: history.SMH.slice(-1) } }, 'missing-daily-prices'],
        [{ ...input, baselineDay: '2026-11-18' }, 'missing-daily-prices'],
        [{ ...input, history: { ...history, MU: [...history.MU, history.MU.at(-1)] } }, 'missing-daily-prices'],
        [{ ...input, splits: { MU: [{ date: previousDay, factor: 2 }] } }, 'daily-split'],
        [{ ...input, history: { ...history, MU: [history.MU[0], { date: previousDay, close: 40 }] } }, 'daily-price-basis'],
    ]
    for (const [candidate, reason] of invalid) {
        const result = await trial.review(candidate)
        assert.equal(result.status, 'waiting-input')
        assert.equal(result.qualification.reason, reason)
    }
    const tie = await trial.review({ ...input, history: { ...history, MU: [history.MU[0], { date: previousDay, close: 102 }] } })
    assert.deepEqual(tie.qualification, { status: 'not-eligible', reason: 'mu-not-weaker' })
})

test('a future-dated packet and a selection field in the control are rejected before reservation', async t => {
    const { trial, input } = fixture(t)
    await assert.rejects(trial.review({ ...input, packets: { ...input.packets,
        base: { Fidelity: 'contains the selection field' } } }), /pole wyboru/)
    await assert.rejects(trial.review({ ...input, packets: { ...input.packets, retail: { asOf: preopen + 1 } } }), /dane po odcięciu/)
    await assert.rejects(trial.review({ ...input, now: preopen + 1 }), /odcięcie w przyszłości/)
    assert.equal(trial.summary().sessions, 0)
    assert.equal((await trial.review(input)).status, 'eligible')
})

test('late and invalid model answers leave no score even after the price outcome', async t => {
    let release
    const { trial, input, moveClock } = fixture(t, async request => {
        if (request.arm === 'data') return answer(request, '70%')
        if (request.arm === 'simulation') return new Promise(resolve => { release = () => resolve(answer(request)) })
        return answer(request)
    })
    const work = trial.review(input)
    await Promise.resolve()
    assert.equal(trial.summary().latest.arms.control.status, 'ok')
    moveClock(openMs)
    release()
    const row = await work
    assert.equal(row.arms.data.status, 'invalid-response')
    assert.equal(row.arms.simulation.status, 'late')
    assert.equal(row.arms.simulation.p, null)
    moveClock(openMs + 60 * minute)
    trial.settle({ day, now: openMs + 60 * minute, source: quotes() })
    const summary = trial.summary()
    assert.equal(summary.commonCases, 0)
    assert.equal(summary.brier.control, null)
    assert.equal(summary.improvement.dataVsControl, null)
    assert.deepEqual(summary.missingArms, { control: 0, data: 1, simulation: 1 })
})

test('a forecast that arrives before the opening but is committed at the opening remains unscored', async t => {
    const { trial, directory, input } = fixture(t)
    const file = join(directory, trial.summary().protocol, day, 'forecast-simulation.json')
    const deadlineTrial = openRetailTrial(directory, { invoke: async request => answer(request),
        clock: () => existsSync(file) ? openMs : preopen })
    const row = await deadlineTrial.review(input)
    assert.equal(row.arms.data.status, 'ok')
    assert.equal(row.arms.simulation.finishedAt, preopen)
    assert.equal(row.arms.simulation.status, 'late')
    assert.equal(row.arms.simulation.p, null)
})

test('a crash during a reserved review leaves late completions or missing arms and never restarts calls', async t => {
    const calls = []
    const { trial, input, moveClock, createTrial } = fixture(t, request =>
        new Promise(resolve => calls.push(() => resolve(answer(request)))))
    const work = trial.review(input)
    moveClock(openMs)
    const recovered = createTrial(() => assert.fail('restarted'))
    assert.equal((await recovered.review({ day, now: openMs, openMs })).arms.control.status, 'interrupted')
    assert.deepEqual(recovered.summary().missingArms, { control: 1, data: 1, simulation: 1 })
    for (const release of calls) release()
    assert.equal((await work).arms.control.status, 'late')
})

test('missed pre-open review does not admit retroactive inputs or call models', async t => {
    const { trial, moveClock, input } = fixture(t, () => assert.fail('model called after the opening'))
    moveClock(openMs)
    const result = await trial.review({ day, now: openMs, openMs })
    assert.equal(result.status, 'skipped-preopen')
    assert.equal(result.cutoff, null)
    assert.equal((await trial.review(input)).status, 'skipped-preopen')
    assert.equal(trial.summary().skippedPreopen, 1)
    assert.equal(trial.settle({ day, now: openMs, source: quotes() }).status, 'outside-primary')
})

test('missing outcome counts after the session, then settles on a complete archival read just once', async t => {
    const { trial, input, moveClock } = fixture(t)
    await trial.review(input)
    const next = regularOpen('2026-11-24')
    moveClock(next)
    const untraded = quotes()
    untraded.MU.byDay[day][0].volume = 0
    assert.equal(trial.settle({ day, now: next, source: untraded }).status, 'missing-prices')
    assert.equal(trial.summary().missingOutcome, 1)
    assert.deepEqual(trial.pendingDays(), [day])
    assert.equal(trial.settle({ day, now: next, source: quotes(101, 202) }).event, 0)
    assert.equal(trial.summary().commonCases, 1)
    assert.equal(trial.summary().missingOutcome, 0)
})

test('a split on the forecast session is permanently unscorable', async t => {
    const { trial, input, moveClock } = fixture(t)
    await trial.review(input)
    const end = openMs + 60 * minute
    moveClock(end)
    const source = quotes()
    source.MU.splits['test-split'] = { date: openMs / 1000, numerator: 2, denominator: 1 }
    assert.equal(trial.settle({ day, now: end, source }).reason, 'intraday-split')
    assert.equal(trial.settle({ day, now: end, source: quotes() }).reason, 'intraday-split')
    assert.equal(trial.summary().missingOutcome, 1)
    assert.deepEqual(trial.pendingDays(), [])
})

test('the audit record detects inconsistent edits to a published answer', async t => {
    const { trial, directory, input } = fixture(t)
    await trial.review(input)
    const file = join(directory, trial.summary().protocol, day, 'forecast-control.json')
    const stored = JSON.parse(readFileSync(file, 'utf8'))
    stored.value.p = 0.99
    writeFileSync(file, JSON.stringify(stored))
    assert.throws(() => trial.summary(), /niespójny zapis/)
})

test('isolated model parsing rejects file, browser and MCP events even with valid final JSON', () => {
    const startup = { type: 'item.completed', item: { type: 'error',
        message: 'Code Mode is unavailable because code-mode host is disabled. Code mode will fail closed.' } }
    const rows = [{ type: 'thread.started', thread_id: 'fixture-thread' }, startup, { type: 'turn.started' }]
    const ending = [{ type: 'item.completed', item: { type: 'agent_message', text: '{"p":0.5}' } }, { type: 'turn.completed' }]
    const output = (...items) => [...rows, ...items, ...ending].map(row => JSON.stringify(row)).join('\n')
    assert.deepEqual(parseIsolatedOutput(output()), { reply: { p: 0.5 }, thread: 'fixture-thread' })
    for (const item of ['command_execution', 'web_search', 'mcp_tool_call', 'file_change']) {
        assert.throws(() => parseIsolatedOutput(output({ type: 'item.started', item: { type: item } })), { code: 'tool-use' })
    }
    assert.throws(() => parseIsolatedOutput(output(startup)), { code: 'tool-use' })
})
