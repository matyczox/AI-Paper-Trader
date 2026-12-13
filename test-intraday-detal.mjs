import assert from 'node:assert/strict'
import {existsSync, mkdtempSync, readdirSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {forRetailSymbol, openRetailJournal} from './intraday-detal.mjs'
import {isWeekday} from './sesje.mjs'

const handles = ['_halaltrader_', 'cmsinvests', 'jtsla4', 'thenewmoney_app']
const fidelityURL = 'https://digital.fidelity.com/prgw/digital/research/src/overview'
const fundURL = 'https://www.defianceetfs.com/muz/'
const splitURL = 'https://example.com/issuer/split-notice'
const symbols = ['MU', 'AMD', 'NVDA']
const friday = '2026-11-20'
const monday = '2026-11-23'
const stamp = (day, time) => `${day}T${time}:00Z`

function fixture(t, options) {
    const folder = mkdtempSync(join(tmpdir(), 'paper-retail-test-'))
    t.after(() => rmSync(folder, {recursive: true, force: true}))
    const directory = join(folder, 'archive')
    return {directory, journal: openRetailJournal(directory, options), reopen: () => openRetailJournal(directory, options)}
}

function fidelity({day = friday, asOf = stamp(day, '21:15'), buyPct = 22, observedAt, rows = [{symbol: 'MU', buyPct}], status = 'ok'} = {}) {
    return {source: 'fidelity', url: fidelityURL, status, frequency: 'daily', sessionDate: day,
        asOf, observedAt, coverage: 'Próbka do 6 walorów', rows}
}

function fund(day, sharesOutstanding, nav, extra = {}) {
    const asOf = stamp(day, day === '2026-11-27' ? '18:00' : '21:00')
    return {source: 'defiance-muz', url: fundURL, frequency: 'daily', status: 'ok', asOf, sessionDate: day,
        coverage: 'MU przez MUZ', rows: [{symbol: 'MU', fundSymbol: 'MUZ', currency: 'USD', sharesOutstanding, nav,
            leverage: -2, shareBasis: 'CUSIP:88636W486', ...extra}]}
}

function post(index, handle, text, day = monday, time = '14:40', fields = {}) {
    const id = String(1000000000000000000n + BigInt(index))
    return {id, handle, url: `https://x.com/${handle}/status/${id}`, text, publishedAt: stamp(day, time), kind: 'wpis autora', ...fields}
}

const sourceOf = (context, id) => context.observations.sources.find(source => source.source === id)

test('odczyt kontrolny i odczyt z pustego folderu nie tworzą archiwum', t => {
    const {directory, journal} = fixture(t)
    const cutoff = stamp(monday, '15:00')
    assert.equal(journal.contextAt(cutoff, symbols, 'kontrola'), null)
    assert.equal(journal.observationAt(cutoff, 'MU'), null)
    const context = journal.contextAt('2026-11-23T10:00:00-05:00', symbols)
    assert.equal(context.cutoff, '2026-11-23T15:00:00.000Z')
    assert.equal(sourceOf(context, 'nasdaq-rtat10').status, 'unknown')
    assert.equal(context.observations.social.bySymbol.MU.authors, null)
    assert.deepEqual(context.evidenceIds, [])
    assert.equal(existsSync(directory), false)
    for (const value of [null, false, '2026-11-23', '2026-11-23T15:00', '2026-02-30T15:00:00Z', new Date(NaN)]) {
        assert.throws(() => journal.contextAt(value, symbols), TypeError)
    }
})

test('Fidelity stosuje zamknięcie sesji, rzeczywistą dostępność i utrwala pierwszy odczyt po restarcie', t => {
    const {directory, journal: reader, reopen} = fixture(t)
    const writer = reopen()
    writer.recordSources([fidelity({asOf: stamp(friday, '20:00')})], stamp(friday, '20:05'))
    writer.recordSources([fidelity()], stamp(friday, '21:10'))
    assert.equal(reader.observationAt(stamp(friday, '21:16'), 'MU'), null)
    writer.recordSources([fidelity({observedAt: stamp(friday, '21:23')})], stamp(friday, '21:21'))
    assert.equal(reader.observationAt(stamp(friday, '21:22'), 'MU'), null)
    const first = reader.observationAt(stamp(friday, '21:23'), 'MU')
    assert.equal(first.observedAt, '2026-11-20T21:23:00.000Z')
    assert.equal(first.asOf, '2026-11-20T21:15:00.000Z')
    assert.equal(first.sessionDate, friday)
    assert.equal(first.metric, 'orders')
    assert.equal(first.buyPct, 22)
    assert.equal(first.ageMs, 8 * 60_000)
    assert.equal(first.status, 'ok')

    const countData = () => readdirSync(directory).filter(file => file.startsWith('source-data-')).length
    const countPolls = () => readdirSync(directory).filter(file => file.startsWith('source-poll-')).length
    const before = countData()
    reopen().recordSources([fidelity()], stamp(friday, '21:23'))
    assert.equal(countPolls(), 3)
    reopen().recordSources([fidelity()], stamp(monday, '14:45'))
    assert.equal(countData(), before)
    assert.equal(countPolls(), 4)
    const previous = reader.observationAt(stamp(monday, '15:00'), 'MU', {sessionDate: friday})
    assert.equal(previous.status, 'ok')
    assert.equal(previous.observedAt, first.observedAt)
    assert.equal(previous.evidenceId, first.evidenceId)
    assert.equal(reader.observationAt(stamp(monday, '15:00'), 'MU', {sessionDate: monday}), null)

    writer.recordSources([fidelity({status: 'unavailable', asOf: null})], stamp(monday, '15:30'))
    assert.equal(sourceOf(reader.contextAt(stamp(monday, '15:30'), symbols), 'fidelity').status, 'unknown')
    assert.equal(sourceOf(reader.contextAt(stamp(monday, '15:00'), symbols), 'fidelity').rows[0].buyPct, 22)
    writer.recordSources([fidelity()], stamp(monday, '16:30'))
    assert.equal(sourceOf(reader.contextAt(stamp(monday, '16:30'), symbols), 'fidelity').status, 'ok')
    assert.equal(reader.observationAt(stamp(monday, '21:05')).status, 'stale')
    writer.recordSources([fidelity({day: monday, rows: [{symbol: 'AMD', buyPct: 0}]})], stamp(monday, '21:21'))
    const latest = reader.contextAt(stamp(monday, '21:30'), symbols)
    assert.equal(reader.observationAt(stamp(monday, '21:30'), 'MU'), null)
    assert.equal(reader.observationAt(stamp(monday, '21:30'), 'AMD').buyPct, 0)
    assert.deepEqual(sourceOf(latest, 'fidelity').missingSymbols, ['MU', 'NVDA'])
})

test('ETF pokazuje wycenę po publikacji i przepływ tylko dla porównywalnych jednostek', t => {
    const thanksgiving = '2026-11-26'
    const wednesday = '2026-11-25'
    const early = '2026-11-27'
    const options = {isSession: day => isWeekday(day) && day !== thanksgiving}
    const {journal} = fixture(t, options)
    journal.recordSources([fund(thanksgiving, 1_002, 29)], stamp(thanksgiving, '21:15'))
    assert.equal(sourceOf(journal.contextAt(stamp(thanksgiving, '21:30'), symbols), 'defiance-muz').status, 'unknown')

    journal.recordSources([fund(wednesday, 1_000, 40)], stamp(wednesday, '21:30'))
    const closed = fund(early, 2_100, 20)
    journal.recordSources([closed], stamp(early, '18:45'))
    assert.equal(sourceOf(journal.contextAt(stamp(early, '18:30'), symbols), 'defiance-muz').status, 'unknown')
    const singlePoint = sourceOf(journal.contextAt(stamp(early, '18:45'), symbols), 'defiance-muz').rows[0]
    assert.equal(singlePoint.fundFlow.status, 'observation-only')
    assert.equal(singlePoint.targetDailyLeverage, -2)
    const split = {sessionDate: early, factor: 2, url: splitURL}
    journal.recordSources([fund(early, 2_100, 20, {split})], stamp(early, '19:00'))
    const adjusted = journal.contextAt(stamp(early, '19:00'), symbols)
    const row = sourceOf(adjusted, 'defiance-muz').rows[0]
    assert.equal(row.fundFlow.status, 'estimate')
    assert.equal(row.fundFlow.previousSharesAdjusted, 2_000)
    assert.equal(row.fundFlow.estimatedFlow, 2_000)
    assert.deepEqual(row.fundFlow.basisUrls, [splitURL])
    assert.equal(adjusted.evidenceIds.length, 2)
    assert.ok(adjusted.evidenceIds.includes(row.fundFlow.priorEvidence.evidenceId))
    row.split.factor = 50
    const retried = sourceOf(journal.contextAt(stamp(early, '19:00'), symbols), 'defiance-muz').rows[0]
    assert.equal(retried.fundFlow.previousSharesAdjusted, 2_000)

    const unrelated = forRetailSymbol(adjusted, 'AMD')
    assert.equal(sourceOf(unrelated, 'defiance-muz'), undefined)
    assert.deepEqual(unrelated.evidenceIds, [])
})

test('X deduplikuje autorów, tekst, udostępnienia i linki bez odgadywania tickerów', t => {
    const {journal, reopen} = fixture(t)
    const [a, b, c, d] = handles
    const stock = post(1, a, 'I bought $MU.')
    const archived = post(12, a, '$NVDA history', friday)
    const posts = [
        stock,
        post(2, a, 'I still hold Micron.', monday, '14:41'),
        post(3, b, 'I BOUGHT $MU!', monday, '14:42'),
        post(4, b, 'I sold $MU and $AMD.', monday, '14:43'),
        post(5, b, 'Check $MU https://issuer.example/news?id=4&utm_source=x', monday, '14:44'),
        post(6, c, 'More about $MU https://issuer.example/news?utm_medium=x&id=4#top', monday, '14:45'),
        post(7, c, 'RT @other: I bought $MU', monday, '14:46'),
        post(8, c, 'Also $NVDA https://twitter.com/someone/status/1000000000000000011', monday, '14:47'),
        post(9, d, 'MU and $TSLA are here.', monday, '14:48'),
        post(10, 'other', 'I bought $MU.', monday, '14:49'),
        post(11, d, 'Sprzedałam $MU.', monday, '14:50'),
        archived,
        post(13, c, 'I bought $MU.', monday, '15:02'),
        post(14, c, 'I bought $MU.', monday, '14:55', {publishedAt: null}),
    ]
    journal.recordSocial({posts, covered: [...handles, 'other'], through: stamp(monday, '15:00')}, stamp(monday, '15:01'))
    assert.equal(journal.contextAt(stamp(monday, '15:00'), symbols).observations.social.bySymbol.MU.authors, null)
    const data = journal.contextAt(stamp(monday, '15:01'), [...symbols, 'TSLA'])
    const {social} = data.observations
    assert.deepEqual(social.coverage.covered, handles)
    assert.deepEqual(Object.keys(social.bySymbol), ['AMD', 'MU', 'NVDA'])
    assert.equal(social.bySymbol.MU.authors, 3)
    assert.deepEqual(social.bySymbol.MU.byStatement, {buy: 1, sell: 1, hold: 1, opinion: 1})
    assert.equal(social.bySymbol.MU.posts.length, 5)
    assert.equal(social.bySymbol.MU.baseline.status, 'insufficient_history')
    assert.equal(social.bySymbol.AMD.authors, 1)
    assert.equal(social.bySymbol.NVDA.authors, 0)
    assert.equal(data.hypotheses, undefined)
    const reactions = journal.contextAt(stamp(monday, '15:01'), symbols, 'reakcje')
    assert.deepEqual(reactions.observations, data.observations)
    assert.match(reactions.hypotheses.framing, /podważy/)
    assert.match(reactions.hypotheses.optionsNearExpiry, /obie strony/)
    assert.match(reactions.hypotheses.dealerOptional, /dodatniej.+ujemnej/)

    const second = reopen()
    second.recordSocial({covered: handles, posts: [{...stock, text: 'I sold $MU.'}, post(15, c, 'I bought $nvda.')]}, stamp(monday, '15:30'))
    const replay = second.contextAt(stamp(monday, '15:01'), symbols)
    assert.deepEqual(replay, data)
    const stockLater = second.contextAt(stamp(monday, '15:30'), symbols).observations.social.bySymbol.MU
    assert.equal(stockLater.posts.find(row => row.url === stock.url).statement, 'buy')
    const onlyMU = forRetailSymbol(reactions, 'MU')
    assert.deepEqual(Object.keys(onlyMU.observations.social.bySymbol), ['MU'])
    assert.deepEqual(onlyMU.evidenceIds, social.bySymbol.MU.posts.map(row => row.evidenceId).sort())
})

test('X porównuje wyłącznie wcześniejsze rzeczywiście obserwowane okna tej samej próbki', t => {
    const {journal} = fixture(t)
    const [a, b] = handles
    function social(day, posts, through = '15:00', seen = '15:01', covered = [a, b]) {
        journal.recordSocial({posts, covered, through: stamp(day, through)}, stamp(day, seen))
    }
    const wed = '2026-11-18', thu = '2026-11-19'
    social(wed, [], '15:00')
    social(thu, [post(16, a, 'I bought $MU on Thursday.', thu)], '14:58')
    social(friday, [post(17, a, 'I bought $MU on Friday.', friday)], '15:00')
    social(friday, [post(18, b, 'I am holding $MU.', friday)], '15:30', '15:31')
    social('2026-11-17', [], '15:25', '15:26')
    social('2026-11-16', [], '15:00', '15:01', [a])
    social(monday, [post(19, a, 'I bought $MU this morning.'), post(20, b, 'I sold Micron this morning.')])
    const benchmark = journal.contextAt(stamp(monday, '15:01'), symbols)
    const current = benchmark.observations.social.bySymbol.MU
    assert.equal(current.authors, 2)
    assert.equal(current.baseline.status, 'ok')
    assert.deepEqual(current.baseline.samples.map(({sessionDate, authors}) => [sessionDate, authors]), [[friday, 1], [thu, 1], [wed, 0]])
    assert.equal(current.baseline.meanAuthors, 2 / 3)
    assert.equal(current.baseline.deltaAuthors, 2 - 2 / 3)
    assert.equal(benchmark.evidenceIds.length, 4)

    journal.recordSocial({at: stamp(monday, '16:00'), accounts: [{handle: a, posts: [post(21, a, '$MU', monday, '15:59', {publishedAt: null})]}],
        handles, errors: {[b]: 'Feed niedostępny'}}, stamp(monday, '16:01'))
    const unknown = journal.contextAt(stamp(monday, '16:01'), symbols).observations.social
    assert.equal(unknown.status, 'unknown')
    assert.equal(unknown.bySymbol.MU.authors, null)
    assert.deepEqual(unknown.coverage.covered, [a])
    assert.deepEqual(unknown.coverage.timed, [])
    assert.equal(journal.contextAt(stamp(monday, '15:01'), symbols).observations.social.bySymbol.MU.baseline.sessions, 3)
})

test('okno X przed otwarciem ma osobny punkt odniesienia i kończy się wraz z próbką śródsesyjną', t => {
    const {journal} = fixture(t)
    const [a] = handles
    const early = post(51, a, 'I hold $MU ahead of the open.', monday, '13:52')
    journal.recordSocial({at: stamp(monday, '14:08'), accounts: [{handle: a, posts: [early]}]}, stamp(monday, '14:09'))
    const premarket = journal.contextAt(stamp(monday, '14:15'), symbols).observations.social
    assert.equal(premarket.window.phase, 'premarket')
    assert.equal(premarket.window.from, '2026-11-23T09:00:00.000Z')
    assert.equal(premarket.bySymbol.MU.authors, 1)

    journal.recordSocial({posts: [early], covered: [a]}, stamp(monday, '14:45'))
    const regular = journal.contextAt(stamp(monday, '14:45'), symbols).observations.social
    assert.equal(regular.window.phase, 'regular')
    assert.equal(regular.bySymbol.MU.authors, 0)
})

test('CFTC daje wyłącznie tygodniowy kontekst NQ po odczycie, a OCC przypisuje wolumen do MU', t => {
    const {journal} = fixture(t)
    const cftc = 'cftc_tff_nq'
    const occ = 'occ_options_mu_0_7d'
    const positions = {source: cftc, url: 'https://publicreporting.cftc.gov/', status: 'ok', frequency: 'weekly',
        asOfKind: 'position-date', positionDate: '2026-11-17', sessionDate: '2026-11-17', asOf: '2026-11-18T04:59:59.999Z',
        publishedAt: null, datasetModifiedAt: '2026-11-20T20:30:08.000Z', coverage: 'Futures Nasdaq 100',
        rows: [{symbol: 'NQ', scope: 'index_futures', openInterest: 125_000, dealer: {long: 10, short: 20, spreading: 3},
            assetManagers: {long: 5, short: 9, spreading: 0}, leveragedFunds: {long: 7, short: 22, spreading: 21}}]}
    const options = {source: occ, url: 'https://www.theocc.com/', status: 'ok', frequency: 'daily',
        asOfKind: 'session-close', sessionDate: friday, asOf: stamp(friday, '21:00'), publishedAt: null,
        methodology: 'Wolumen wygasań w ciągu 7 dni bez przypisania strony transakcji',
        rows: [{symbol: 'MU', scope: 'equity_options', callVolume: 597_464, putVolume: 531_197, grossVolume: 1_128_661,
            minDte: 0, maxDte: 7, expirations: [friday, '2026-11-27'],
            noRecordDates: ['2026-11-21', '2026-11-22', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26'],
            reportedExchanges: ['A', 'B'], volumeUnit: 'contracts', openInterest: null}]}
    journal.recordSources([positions, options], stamp(friday, '21:25'))
    const before = journal.contextAt(stamp(friday, '21:24'), symbols)
    assert.equal(sourceOf(before, cftc).status, 'unknown')
    assert.equal(sourceOf(before, occ).status, 'unknown')
    assert.deepEqual(before.evidenceIds, [])

    const context = journal.contextAt(stamp(monday, '14:15'), symbols, 'reakcje')
    assert.equal(sourceOf(context, cftc).positionDate, '2026-11-17')
    assert.equal(sourceOf(context, cftc).publishedAt, null)
    assert.equal(sourceOf(context, cftc).datasetModifiedAt, positions.datasetModifiedAt)
    assert.equal(sourceOf(context, cftc).observedAt, '2026-11-20T21:25:00.000Z')
    assert.equal(sourceOf(context, cftc).status, 'ok')
    assert.equal(sourceOf(context, cftc).rows.length, 1)
    assert.equal(sourceOf(context, cftc).rows[0].symbol, 'NQ')
    assert.equal(sourceOf(context, cftc).rows[0].contractCode, '209742')
    assert.equal(sourceOf(context, occ).rows[0].scope, 'equity_options')
    assert.equal(sourceOf(context, occ).rows[0].openInterest, null)
    assert.equal(sourceOf(context, occ).rows[0].grossVolume, 1_128_661)
    assert.equal(sourceOf(context, occ).rows[0].volumeUnit, 'contracts')
    assert.equal(sourceOf(context, occ).rows[0].noRecordDates.length, 6)
    const amd = forRetailSymbol(context, 'AMD')
    assert.equal(sourceOf(amd, cftc).rows[0].symbol, 'NQ')
    assert.equal(sourceOf(amd, occ), undefined)
    assert.equal(amd.evidenceIds.length, 1)
    assert.equal(sourceOf(journal.contextAt('2026-11-30T15:00Z', symbols), cftc).status, 'stale')

    journal.recordSources([{...options, rows: [{...options.rows[0], putVolume: -1}]}], stamp(monday, '15:00'))
    assert.equal(sourceOf(journal.contextAt(stamp(monday, '15:00'), symbols), occ).status, 'unknown')
})
