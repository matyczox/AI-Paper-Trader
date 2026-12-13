// Testy wyszukiwarki wzorców na syntetycznych świecach z ręcznie policzonymi wynikami. Bez sieci; zapis tylko w katalogach tymczasowych.
// Uruchomienie: node test-wzorce.mjs
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as w from './wzorce.mjs'
import { trialSymbols } from './proby.mjs'
import { cost } from './papier.mjs'
import { nextSession } from './sesje.mjs'

let passed = 0
const test = async (name, fn) => {
    try { await fn(); passed++; console.log('OK   ' + name) } catch (error) { console.log('FAIL ' + name + '\n' + error.stack); process.exitCode = 1 }
}
const near = (actual, expected, eps = 1e-12, note = '') => assert.ok(Math.abs(actual - expected) <= eps, note + ' oczekiwano ' + expected + ', jest ' + actual)

function weekdays(from, count) {
    const days = [from]
    while (days.length < count) days.push(nextSession(days.at(-1)))
    return days
}

// Osiem sesji SMH od poniedziałku 2024-03-04 (wejście 2024-03-04 = sesja 0).
const O = [100, 103, 100, 104, 106, 105, 104, 108]
const C = [102, 101, 104, 103, 108, 104, 107, 106]
const days = weekdays('2024-03-04', 8)
const bars = days.map((date, i) => ({ date, open: O[i], high: Math.max(O[i], C[i]), low: Math.min(O[i], C[i]), close: C[i] }))
const fee = 0.001
const buy = 1 + fee, sell = 1 - fee
const borrowDay = 0.03 / 365

const makeRule = (over = {}, symbols = ['SMH']) => {
    const { errors, rule } = w.validateRule({ id: 't', hipoteza: 'test', symbole: symbols, kierunek: 'long', wejscie: 'otwarcie',
        wyjscie: { typ: 'zamkniecie', sesjePo: 0 }, ...over })
    assert.deepEqual(errors, [])
    return rule
}
const runMini = (over, options = {}) => w.runRule(w.prepareSeries('SMH', bars, bars, options.dividends ?? []), makeRule(over), { fee, ...options })
const entriesOf = run => run.trades.map(t => t.entryIdx)

await test('stałe protokołu zgodne z projektem i z resztą systemu', () => {
    assert.equal(w.protocol.fee, cost)
    assert.equal(w.protocol.discovery.from, '2005-01-01')
    assert.equal(w.protocol.discovery.to, '2019-12-31')
    assert.equal(w.protocol.check.from, '2020-01-01')
    assert.deepEqual(w.protocol.subperiods.map(p => p.label), ['2005–2013', '2014–2019', '2020–2023', '2024+'])
    assert.equal(w.protocol.placeboDraws, 5000)
    assert.equal(w.protocol.betaSessions, 63)
    assert.equal(w.protocol.checkPlaceboPercentile, 90)
    assert.equal(w.protocol.minPositiveSubperiods, 3)
    assert.throws(() => { w.protocol.fee = 0 }, TypeError)
})

await test('long i short otwarcie→zamknięcie tej samej sesji: koszty i pożyczka', () => {
    const long = runMini({})
    assert.equal(long.trades.length, 8)
    long.trades.forEach((t, i) => near(t.net, C[i] * sell / (O[i] * buy) - 1, 1e-12, 'long sesja ' + i))
    const short = runMini({ kierunek: 'short' })
    assert.equal(short.trades.length, 8)
    // Short: sprzedaż po otwarciu minus prowizja, odkupienie po zamknięciu plus prowizja, jeden dzień pożyczki.
    short.trades.forEach((t, i) => near(t.net, (O[i] * sell - C[i] * buy) / O[i] - borrowDay, 1e-12, 'short sesja ' + i))
    assert.ok(short.trades.every(t => t.side === 'short' && t.excess === null && t.measure === t.net))
})

await test('koszt zerowy daje zwykły zwrot', () => {
    const run = runMini({}, { fee: 0 })
    run.trades.forEach((t, i) => near(t.net, C[i] / O[i] - 1))
})

await test('kierunek z_ruchem_wczoraj i przeciw_ruchowi_wczoraj (ruch = zamknięcie do zamknięcia sesji poprzedzającej)', () => {
    const withIt = runMini({ kierunek: 'z_ruchem_wczoraj' })
    assert.deepEqual(entriesOf(withIt), [2, 3, 4, 5, 6, 7])
    assert.deepEqual(withIt.trades.map(t => t.side), ['short', 'long', 'short', 'long', 'short', 'long'])
    const against = runMini({ kierunek: 'przeciw_ruchowi_wczoraj' })
    assert.deepEqual(against.trades.map(t => t.side), ['long', 'short', 'long', 'short', 'long', 'short'])
    near(withIt.trades[0].net, (O[2] * sell - C[2] * buy) / O[2] - borrowDay)
    near(withIt.trades[1].net, C[3] * sell / (O[3] * buy) - 1)
})

await test('kierunek z_luka i przeciw_luce (luka zerowa pomijana)', () => {
    const withIt = runMini({ kierunek: 'z_luka' })
    assert.deepEqual(entriesOf(withIt), [1, 2, 4, 5, 7])
    assert.deepEqual(withIt.trades.map(t => t.side), ['long', 'short', 'long', 'short', 'long'])
    const against = runMini({ kierunek: 'przeciw_luce' })
    assert.deepEqual(against.trades.map(t => t.side), ['short', 'long', 'short', 'long', 'short'])
})

await test('warunki: luka, |luka|, ruch, dzień tygodnia; pula placebo bez warunków', () => {
    const big = runMini({ kierunek: 'z_luka', warunki: { lukaAbs: { min: 2 } } })
    assert.deepEqual(entriesOf(big), [4, 5])
    near(big.trades[0].net, C[4] * sell / (O[4] * buy) - 1)
    near(big.trades[1].net, (O[5] * sell - C[5] * buy) / O[5] - borrowDay)
    assert.deepEqual(big.pool.map(row => row.idx), [1, 2, 4, 5, 7], 'pula to wszystkie dni z kierunkiem, bez warunków')
    assert.deepEqual(entriesOf(runMini({ warunki: { luka: { max: -0.5 } } })), [2, 5])
    assert.deepEqual(entriesOf(runMini({ warunki: { luka: { min: 0, max: 1 } } })), [1, 3, 6, 7])
    assert.deepEqual(entriesOf(runMini({ warunki: { ruchWczoraj: { min: 0 } } })), [3, 5, 7])
    assert.deepEqual(entriesOf(runMini({ warunki: { ruchWczorajAbs: { min: 3 } } })), [5, 6])
    assert.deepEqual(entriesOf(runMini({ warunki: { dzienTygodnia: [1] } })), [0, 5])
    assert.deepEqual(entriesOf(runMini({ warunki: { dzienTygodnia: [2, 1] } })), [0, 1, 5, 6])
    // Wszystkie warunki naraz muszą być spełnione.
    assert.deepEqual(entriesOf(runMini({ warunki: { luka: { max: 0 }, dzienTygodnia: [1] } })), [5])
    // Dzisiejszy ruch przy wejściu na zamknięciu jest dozwolony: C2, C4, C6 po wzrostowych sesjach, wyjście na otwarciu następnej.
    const today = runMini({ wejscie: 'zamkniecie', wyjscie: { typ: 'otwarcie', sesjePo: 1 }, warunki: { ruchWczoraj: { min: 0, sesja: 'dzis' } } })
    assert.deepEqual(entriesOf(today), [2, 4, 6])
    near(today.trades[0].net, O[3] * sell / (C[2] * buy) - 1)
})

await test('wejście i wyjście: sesjePo, nienakładanie, okna kolejne bez przerwy', () => {
    // otwarcie → zamknięcie po 2 sesjach: wejścia 0 i 3, bo sesje 1, 2, 4, 5 wypadają w trwającej pozycji.
    const two = runMini({ wyjscie: { typ: 'zamkniecie', sesjePo: 2 } })
    assert.deepEqual(entriesOf(two), [0, 3])
    near(two.trades[0].net, C[2] * sell / (O[0] * buy) - 1)
    near(two.trades[1].net, C[5] * sell / (O[3] * buy) - 1)
    assert.equal(two.trades[0].exit, days[2])
    assert.equal(two.pool.length, 6, 'pula: każde wejście, dla którego istnieje wyjście')
    // otwarcie → otwarcie po 1 sesji: wejście w tej samej chwili co wyjście poprzedniej pozycji jest dozwolone.
    const oo = runMini({ wyjscie: { typ: 'otwarcie', sesjePo: 1 } })
    assert.deepEqual(entriesOf(oo), [0, 1, 2, 3, 4, 5, 6])
    oo.trades.forEach(t => near(t.net, O[t.entryIdx + 1] * sell / (O[t.entryIdx] * buy) - 1))
    const cc = runMini({ wejscie: 'zamkniecie', wyjscie: { typ: 'zamkniecie', sesjePo: 1 } })
    assert.deepEqual(entriesOf(cc), [0, 1, 2, 3, 4, 5, 6])
    cc.trades.forEach(t => near(t.net, C[t.entryIdx + 1] * sell / (C[t.entryIdx] * buy) - 1))
    // Odniesienie nocne: zamknięcie → otwarcie następnej sesji.
    const night = runMini({ wejscie: 'zamkniecie', wyjscie: { typ: 'otwarcie', sesjePo: 1 } })
    assert.deepEqual(entriesOf(night), [0, 1, 2, 3, 4, 5, 6])
    night.trades.forEach(t => near(t.net, O[t.entryIdx + 1] * sell / (C[t.entryIdx] * buy) - 1))
    // Zamknięcie → zamknięcie po 2: 0, 2, 4 (6 nie ma wyjścia).
    assert.deepEqual(entriesOf(runMini({ wejscie: 'zamkniecie', wyjscie: { typ: 'zamkniecie', sesjePo: 2 } })), [0, 2, 4])
    // Wyjście na otwarciu po 2 sesjach z wejścia na otwarciu: okno kończy się w chwili następnego wejścia.
    assert.deepEqual(entriesOf(runMini({ wyjscie: { typ: 'otwarcie', sesjePo: 2 } })), [0, 2, 4])
})

await test('pożyczka shorta według dni kalendarzowych (także przez weekend) i dywidenda shorta', () => {
    const multi = runMini({ kierunek: 'short', wyjscie: { typ: 'zamkniecie', sesjePo: 2 } })
    assert.deepEqual(entriesOf(multi), [0, 3])
    near(multi.trades[0].net, (O[0] * sell - C[2] * buy) / O[0] - 3 * borrowDay)
    // 2024-03-07 (czwartek) → 2024-03-11 (poniedziałek): 4 dni różnicy + 1.
    near(multi.trades[1].net, (O[3] * sell - C[5] * buy) / O[3] - 5 * borrowDay)
    const weekend = runMini({ kierunek: 'short', wejscie: 'zamkniecie', wyjscie: { typ: 'otwarcie', sesjePo: 1 } })
    const friday = weekend.trades.find(t => t.entryIdx === 4)
    near(friday.net, (C[4] * sell - O[5] * buy) / C[4] - 4 * borrowDay)
    // Dywidenda z datą ex w (dzień wejścia, dzień wyjścia]: sesja 1 = 2024-03-05.
    const dividends = [{ date: days[1], amount: 1 }]
    const long = runMini({ wejscie: 'zamkniecie', wyjscie: { typ: 'zamkniecie', sesjePo: 1 } }, { dividends })
    near(long.trades[0].net, (C[1] * sell + 1) / (C[0] * buy) - 1, 1e-12, 'dywidenda w dniu wyjścia należy się')
    near(long.trades[1].net, C[2] * sell / (C[1] * buy) - 1, 1e-12, 'ex w dniu wejścia nie należy się')
    const short = runMini({ kierunek: 'short', wejscie: 'zamkniecie', wyjscie: { typ: 'zamkniecie', sesjePo: 1 } }, { dividends })
    near(short.trades[0].net, (C[0] * sell - C[1] * buy - 1) / C[0] - 2 * borrowDay)
    // Ta sama sesja: dywidenda pomijalna.
    runMini({}, { dividends }).trades.forEach((t, i) => near(t.net, C[i] * sell / (O[i] * buy) - 1))
})

// Seria z dokładną betą 2: zwrot logarytmiczny spółki = 2 × zwrot SMH, z wyjątkiem dnia wejścia (70) i sesji 6 (poza oknem).
const betaDays = weekdays('2023-06-01', 90)
const benchClose = betaDays.map((_, j) => 100 * (1 + 0.02 * Math.sin(j * 0.7)))
const benchOpen = benchClose.map((c, j) => j === 0 ? 100 : benchClose[j - 1] * (1 + 0.004 * Math.cos(j)))
const assetClose = []
benchClose.forEach((c, j) => {
    if (j === 0) assetClose.push(50)
    else if (j === 70) assetClose.push(assetClose[j - 1] * 1.5)
    else if (j === 6) assetClose.push(assetClose[j - 1] * 0.5)
    else assetClose.push(assetClose[j - 1] * (c / benchClose[j - 1]) ** 2)
})
const assetOpen = assetClose.map((c, j) => j === 0 ? 50 : assetClose[j - 1] * (1 + 0.003 * Math.sin(j)))
const mk = (closes, opens) => betaDays.map((date, j) => ({ date, open: opens[j], high: Math.max(opens[j], closes[j]), low: Math.min(opens[j], closes[j]), close: closes[j] }))

await test('nadwyżka = netto − beta × netto SMH; beta z 63 zwrotów bez dnia wejścia', () => {
    const asset = mk(assetClose, assetOpen), bench = mk(benchClose, benchOpen)
    const series = w.prepareSeries('T', asset, bench)
    const run = w.runRule(series, makeRule({}, ['T']), { fee })
    assert.equal(run.trades[0].entryIdx, 64, 'pierwsza sesja z pełnymi 63 zwrotami przed wejściem')
    assert.ok(run.skippedNoBeta >= 64)
    const day70 = run.trades.find(t => t.entryIdx === 70)
    near(day70.beta, 2, 1e-9, 'beta bez zwrotu z dnia wejścia i bez zwrotu sprzed okna')
    const netA = assetClose[70] * sell / (assetOpen[70] * buy) - 1
    const netB = benchClose[70] * sell / (benchOpen[70] * buy) - 1
    near(day70.net, netA, 1e-12)
    near(day70.bench, netB, 1e-12)
    near(day70.excess, netA - 2 * netB, 1e-9)
    assert.ok(Math.abs(run.trades.find(t => t.entryIdx === 71).beta - 2) > 0.02, 'okno przesuwa się: sesja 70 wchodzi do bety dopiero od dnia 71')
    // Short: ta sama beta, zwroty obu nóg w kierunku shorta z pożyczką.
    const short = w.runRule(series, makeRule({ kierunek: 'short' }, ['T']), { fee }).trades.find(t => t.entryIdx === 70)
    const sa = (assetOpen[70] * sell - assetClose[70] * buy) / assetOpen[70] - borrowDay
    const sb = (benchOpen[70] * sell - benchClose[70] * buy) / benchOpen[70] - borrowDay
    near(short.excess, sa - 2 * sb, 1e-9)
    assert.equal(short.measure, short.excess)
})

await test('reżim SMH względem SMA200 na poprzednim zamknięciu', () => {
    const closes = Array.from({ length: 260 }, (_, j) => j < 230 ? 100 + j : 329 - 10 * (j - 229))
    const d = weekdays('2022-01-03', 260)
    const series = d.map((date, j) => ({ date, open: closes[j], high: closes[j] + 1, low: closes[j] - 1, close: closes[j] }))
    const s = w.prepareSeries('SMH', series, series)
    const ref = j => j < 199 ? null : closes[j] > closes.slice(j - 199, j + 1).reduce((a, b) => a + b, 0) / 200
    const expect = flag => Array.from({ length: 260 }, (_, e) => e).filter(e => e >= 1 && ref(e - 1) === flag)
    assert.ok(expect(true).length > 20 && expect(false).length > 5)
    for (const flag of [true, false]) {
        const run = w.runRule(s, makeRule({ warunki: { smhPowyzejSma200: flag } }), { fee })
        assert.deepEqual(entriesOf(run), expect(flag))
        assert.ok(run.trades.every(t => t.regime === (flag ? 'powyzej' : 'ponizej')))
    }
})

await test('walidator odrzuca patrzenie w przyszłość i błędne okna', () => {
    const bad = over => w.validateRule({ id: 'x', hipoteza: 'h', symbole: ['MU'], kierunek: 'long', wejscie: 'otwarcie', wyjscie: { typ: 'zamkniecie', sesjePo: 0 }, ...over })
    const messages = over => bad(over).errors.join(' | ')
    assert.match(messages({ wejscie: 'zamkniecie', wyjscie: { typ: 'otwarcie', sesjePo: 1 }, warunki: { luka: { min: 1, sesja: 'jutro' } } }), /jutrzejszej luki.*patrzenie w przyszłość/)
    assert.match(messages({ warunki: { ruchWczoraj: { min: 1, sesja: 'dzis' } } }), /dzisiejszego zamknięcia.*wejście jest na otwarciu/)
    assert.match(messages({ warunki: { ruchWczorajAbs: { min: 1, sesja: 'jutro' } } }), /jutrzejszej/)
    assert.match(messages({ wejscie: 'zamkniecie' }), /wyjście musi wypadać po wejściu/)
    assert.match(messages({ wejscie: 'zamkniecie', wyjscie: { typ: 'otwarcie', sesjePo: 0 } }), /wyjście musi wypadać po wejściu/)
    assert.match(messages({ wyjscie: { typ: 'otwarcie', sesjePo: 0 } }), /wyjście musi wypadać po wejściu/)
    assert.match(messages({ wyjscie: { typ: 'zamkniecie', sesjePo: 21 } }), /od 0 do 20/)
    assert.match(messages({ wyjscie: { typ: 'zamkniecie', sesjePo: -1 } }), /od 0 do 20/)
    assert.match(messages({ wyjscie: { typ: 'zamkniecie', sesjePo: 1.5 } }), /całkowitą/)
    assert.match(messages({ kierunek: 'w_gore' }), /„kierunek”/)
    assert.match(messages({ wejscie: 'srodek' }), /„wejscie”/)
    assert.match(messages({ warunki: { luka: { min: 3, max: 1 } } }), /min jest większe niż max/)
    assert.match(messages({ warunki: { luka: {} } }), /wymaga min lub max/)
    assert.match(messages({ warunki: { dzienTygodnia: [0] } }), /dzienTygodnia/)
    assert.match(messages({ warunki: { dzienTygodnia: [6] } }), /dzienTygodnia/)
    assert.match(messages({ warunki: { jutrzejszaCena: true } }), /nieznany warunek/)
    assert.match(messages({ literowka: 1 }), /nieznane pole/)
    assert.match(messages({ symbole: [] }), /symbole/)
    assert.match(messages({ hipoteza: ' ' }), /hipoteza/)
    assert.match(messages({ warunki: { smhPowyzejSma200: 'tak' } }), /true albo false/)
    assert.ok(bad({ wyjscie: { typ: 'zamkniecie', sesjePo: 21 } }).errors.every(text => text.startsWith('Reguła „x”')), 'komunikat wskazuje regułę')
    assert.equal(bad({ wyjscie: { typ: 'zamkniecie', sesjePo: 21 } }).rule, null)
    // Poprawne warianty przechodzą.
    assert.deepEqual(bad({ wejscie: 'zamkniecie', wyjscie: { typ: 'otwarcie', sesjePo: 1 }, warunki: { luka: { min: 1 }, ruchWczoraj: { min: 0, sesja: 'dzis' } } }).errors, [])
    assert.deepEqual(bad({ warunki: { luka: { min: 1 }, ruchWczoraj: { max: 0 }, smhPowyzejSma200: false, bezWynikow: true } }).errors, [])
    assert.deepEqual(bad({ wejscie: 'zamkniecie', wyjscie: { typ: 'zamkniecie', sesjePo: 1 } }).errors, [])
    // Badanie z jedną złą regułą jest odrzucane w całości.
    assert.throws(() => w.validateStudy({ opis: 'x', reguly: [
        { id: 'a', hipoteza: 'h', symbole: ['MU'], kierunek: 'long', wejscie: 'otwarcie', wyjscie: { typ: 'zamkniecie', sesjePo: 0 } },
        { id: 'b', hipoteza: 'h', symbole: ['MU'], kierunek: 'long', wejscie: 'otwarcie', wyjscie: { typ: 'zamkniecie', sesjePo: 0 }, warunki: { ruchWczoraj: { min: 1, sesja: 'dzis' } } },
    ] }), /Badanie odrzucone przez walidator[\s\S]*Reguła „b”/)
    assert.throws(() => w.validateStudy({ reguly: [] }), /opis/)
    assert.throws(() => w.validateStudy({ opis: 'x', reguly: [
        { id: 'a', hipoteza: 'h', symbole: ['MU'], kierunek: 'long', wejscie: 'otwarcie', wyjscie: { typ: 'zamkniecie', sesjePo: 0 } },
        { id: 'a', hipoteza: 'h2', symbole: ['MU'], kierunek: 'short', wejscie: 'otwarcie', wyjscie: { typ: 'zamkniecie', sesjePo: 0 } },
    ] }), /powtórzone id/)
})

await test('koszyk, wielkość liter symboli i hash reguły (bez id i hipotezy)', () => {
    assert.deepEqual(makeRule({}, 'koszyk').symbole, [...trialSymbols])
    assert.deepEqual(makeRule({}, ['mu', 'MU', 'smh']).symbole, ['MU', 'SMH'])
    const a = makeRule({ warunki: { luka: { min: 1, max: 5 }, dzienTygodnia: [3, 1] } }, ['MU'])
    const b = makeRule({ id: 'inne', hipoteza: 'inne zdanie', warunki: { dzienTygodnia: [1, 3], luka: { max: 5, min: 1 } } }, ['mu'])
    assert.equal(w.ruleHash(a), w.ruleHash(b))
    assert.notEqual(w.ruleHash(a), w.ruleHash(makeRule({ warunki: { luka: { min: 1, max: 6 } } }, ['MU'])))
    assert.notEqual(w.ruleHash(a), w.ruleHash(makeRule({ kierunek: 'short', warunki: a.warunki }, ['MU'])))
    assert.match(w.ruleHash(a), /^[0-9a-f]{64}$/)
})

const group = (idx, val, count) => ({ pool: { idx, val, contiguous: idx.every((v, i) => i === 0 || v === idx[i - 1] + 1) }, count })

await test('placebo: deterministyczne przy stałym ziarnie i poprawne w przypadkach skrajnych', () => {
    const idx = Array.from({ length: 10 }, (_, i) => i), val = idx.map(i => i + 1)
    const a = w.placeboPercentile([group(idx, val, 3)], 6, 1, 2000)
    assert.equal(a, w.placeboPercentile([group(idx, val, 3)], 6, 1, 2000), 'to samo ziarno, ten sam wynik')
    assert.equal(w.placeboPercentile([group(idx, val, 3)], 100, 1, 500), 100, 'obserwowana nad każdym losowaniem')
    assert.equal(w.placeboPercentile([group(idx, val, 3)], -100, 1, 500), 0, 'obserwowana pod każdym losowaniem')
    assert.equal(w.placeboPercentile([group(idx, val, 10)], 5.5, 1, 500), 50, 'wszystkie dni: remis ze wszystkimi losowaniami = 50, nie 100')
    assert.equal(w.placeboPercentile([group(idx, val, 0)], 5, 1, 500), null)
    assert.equal(w.placeboPercentile([group(idx, val, 11)], 5, 1, 500), null, 'więcej wejść niż dni')
    assert.equal(w.placeboPercentile([group(idx, val, 3)], null, 1, 500), null)
    // Mediana losowych trójek z 1..10 to około 5,5: percentyl wartości 5,5 jest bliski 50.
    near(w.placeboPercentile([group(idx, val, 3)], 5.5, 1, 5000), 50, 4)
    // Pula z dziurami i odstęp 1: zbiór {1,2,3} po dwa: średnie 1,5; 2; 2,5.
    near(w.placeboPercentile([group([0, 5, 9], [1, 2, 3], 2)], 2, 1, 3000), 50, 4)
})

await test('placebo z odstępem: równomierne losowanie wśród dozwolonych układów (zgodne z wyliczeniem)', () => {
    // 10 dni, 5 wejść co najmniej 2 sesje od siebie: 6 możliwych układów o średnich 5,0 / 5,2 / ... / 6,0.
    const idx = Array.from({ length: 10 }, (_, i) => i), val = idx.map(i => i + 1)
    near(w.placeboPercentile([group(idx, val, 5)], 5.6, 2, 5000), 100 * 3.5 / 6, 3)
    assert.equal(w.placeboPercentile([group(idx, val, 5)], 6.01, 2, 500), 100)
    assert.equal(w.placeboPercentile([group(idx, val, 5)], 4.99, 2, 500), 0)
    assert.equal(w.placeboPercentile([group(idx, val, 6)], 5, 2, 500), null, 'sześć wejść co 2 sesje nie mieści się w 10 dniach')
    // Pula z dziurami (zachłanne dobieranie): dwa skupiska, odstęp 3 → pary tylko między skupiskami (9 układów).
    const gaps = group([0, 1, 2, 10, 11, 12], [1, 2, 3, 10, 11, 12], 2)
    near(w.placeboPercentile([gaps], 6.5, 3, 4000), 50, 4)
    assert.equal(w.placeboPercentile([gaps], 9, 3, 300), 100)
    assert.equal(w.placeboPercentile([group([0, 1, 2, 10, 11, 12], [1, 2, 3, 10, 11, 12], 3)], 6, 3, 300), null, 'trzy wejścia się nie zmieszczą')
    // Dwie spółki naraz: obie grupy losowane osobno, średnia z sumy.
    const two = w.placeboPercentile([group(idx, val, 2), group(idx, val.map(v => v * 10), 2)], 1e6, 1, 200)
    assert.equal(two, 100)
})

await test('bootstrap blokowy: stałe ziarno, przedział obejmuje średnią, brak przy mniej niż 4 kwartałach', () => {
    const trades = Array.from({ length: 80 }, (_, i) => ({ quarter: '2020-' + (1 + (i % 8)), net: (i % 7 - 3) / 100 + 0.01, excess: null }))
    const a = w.blockInterval(trades, t => t.net), b = w.blockInterval(trades, t => t.net)
    assert.deepEqual(a, b)
    const m = trades.reduce((s, t) => s + t.net, 0) / trades.length
    assert.ok(a[0] < m && m < a[1] && a[0] < a[1])
    assert.equal(w.blockInterval(trades.slice(0, 12).map(t => ({ ...t, quarter: '2020-1' })), t => t.net), null)
    assert.equal(w.blockInterval(trades, t => t.excess), null)
})

await test('najlepszy rok usuwany z całości (suma zwrotów netto)', () => {
    const t = (entry, net) => ({ entry, net })
    const out = w.withoutBestYear([t('2020-01-02', 0.10), t('2020-02-03', 0.05), t('2021-01-04', -0.01), t('2021-05-04', -0.02), t('2022-01-03', 0.001)])
    assert.equal(out.rok, '2020')
    assert.equal(out.n, 3)
    near(out.srednia, (-0.01 - 0.02 + 0.001) / 3)
    assert.equal(w.withoutBestYear([t('2020-01-02', 0.1)]).srednia, null, 'jeden rok: po usunięciu nic nie zostaje')
})

const okResult = () => ({
    okresy: { odkrycie: { n: 100, srednia: 0.001, placebo: 99.9 }, sprawdzenie: { n: 50, srednia: 0.002, placebo: 95 } },
    podokresy: [0.1, 0.1, 0.1, 0.1].map(x => ({ n: 10, srednia: x })), bezNajlepszegoRoku: { rok: '2010', srednia: 0.0005 },
})

await test('werdykt: każdy niespełniony warunek z osobna, próg placebo zależy od liczby reguł', () => {
    assert.deepEqual(w.judge(okResult(), 9), [])
    const one = (change, pattern, count = 9) => {
        const r = okResult()
        change(r)
        const failed = w.judge(r, count)
        assert.equal(failed.length, 1, 'oczekiwano dokładnie jednego niespełnionego warunku: ' + failed.join(' | '))
        assert.match(failed[0], pattern)
    }
    one(r => { r.okresy.odkrycie.srednia = -0.001 }, /odkrycie: średnia netto/)
    one(r => { r.okresy.odkrycie.srednia = 0 }, /odkrycie: średnia netto/)
    one(r => { r.okresy.odkrycie.placebo = 99.0 }, /odkrycie: percentyl placebo 99\.0 poniżej wymaganego 99\.44/)
    one(r => { r.okresy.odkrycie.placebo = null }, /odkrycie: brak percentyla/)
    one(r => { r.okresy.sprawdzenie.srednia = -0.001 }, /sprawdzenie: średnia netto/)
    one(r => { r.okresy.sprawdzenie.placebo = 89.9 }, /sprawdzenie: percentyl placebo 89\.9 poniżej wymaganego 90\.00/)
    one(r => { r.podokresy[0].srednia = -1; r.podokresy[1].srednia = 0 }, /podokresy: .*2 z 4/)
    one(r => { r.bezNajlepszegoRoku.srednia = -0.0001 }, /bez najlepszego roku \(2010\)/)
    one(r => { r.okresy.odkrycie = { n: 0, srednia: null, placebo: null } }, /odkrycie: brak transakcji/)
    // Progi: dokładnie 90 przechodzi, 3 z 4 podokresów wystarcza.
    const edge = okResult()
    edge.okresy.sprawdzenie.placebo = 90
    edge.podokresy[3].srednia = -0.5
    assert.deepEqual(w.judge(edge, 9), [])
    // Próg odkrycia: 100 × (1 − 0,05 / N).
    const r = okResult()
    r.okresy.odkrycie.placebo = 99.0
    assert.deepEqual(w.judge(r, 1), [])
    assert.deepEqual(w.judge(r, 4), [], '98,75 < 99')
    assert.equal(w.judge(r, 6).length, 1, '99,17 > 99')
})

await test('wyniki publikacji: reakcja na pierwszą cenę po publikacji, okna z wynikami wycinane, brak dat = nieznane', () => {
    assert.deepEqual(w.reactionSlots(['2024-03-06T21:05:00Z'], days), [6], 'po zamknięciu → otwarcie następnej sesji')
    assert.deepEqual(w.reactionSlots(['2024-03-07T12:00:00Z'], days), [6], 'przed otwarciem → otwarcie tej sesji')
    assert.deepEqual(w.reactionSlots(['2024-03-07T17:00:00Z'], days), [7], 'w trakcie sesji → zamknięcie')
    assert.deepEqual(w.reactionSlots(['2024-03-09T15:00:00Z'], days), [10], 'sobota → otwarcie poniedziałku')
    const earnings = { slots: [6], from: '2024-03-06' }
    assert.deepEqual(entriesOf(runMini({ warunki: { bezWynikow: true } }, { earnings })), [2, 4, 5, 6, 7], 'sesje przed pierwszą znaną publikacją i sesja z reakcją odpadają')
    const night = runMini({ wejscie: 'zamkniecie', wyjscie: { typ: 'otwarcie', sesjePo: 1 } }, { earnings: { slots: [6], from: '2024-03-04' } })
    assert.deepEqual(entriesOf(night), [0, 1, 3, 4, 5, 6], 'noc z publikacją jest pominięta')
    const rule = makeRule({ warunki: { bezWynikow: true } })
    const series = { SMH: w.prepareSeries('SMH', bars, bars) }
    const unknown = w.evaluateRule(rule, series, { ruleCount: 1, fee, earnings: { SMH: null } })
    assert.equal(unknown.werdykt, 'nieokreślona')
    assert.equal(unknown.wyniki, 'nieznane')
    assert.match(unknown.niespelnione[0], /nie zgaduję/)
    assert.equal(w.evaluateRule(rule, series, { ruleCount: 1, fee, earnings: { SMH: [] } }).werdykt, 'nieokreślona')
})

await test('kontrola sensu: otwarcie→zamknięcie + noc ≈ zamknięcie→zamknięcie (ręcznie policzone)', () => {
    const d = w.dailyDecomposition([{ open: 100, close: 110 }, { open: 121, close: 121 }, { open: 121, close: 133.1 }])
    near(d.otwarcieZamkniecie, 0.05)
    near(d.noc, 0.05)
    near(d.zamkniecieZamkniecie, 0.1)
    near(d.roznica, 0)
    assert.equal(d.sesje, 3)
})

// Syntetyczny SMH od 2005 do 2026: co 20. sesja luka +3% i wzrost +5% do zamknięcia, reszta cicha.
function syntheticMarket() {
    const d = weekdays('2005-01-03', 5500)
    let previous = 100
    const series = d.map((date, i) => {
        const jump = i % 20 === 7
        const open = previous * (jump ? 1.03 : 1)
        const close = open * (jump ? 1.05 : 1 + (i % 2 ? 0.0004 : -0.0004))
        previous = close
        return { date, open, high: Math.max(open, close), low: Math.min(open, close), close }
    })
    return { SMH: { bars: series, dividends: [] } }
}
const market = syntheticMarket()
const loadFake = counter => async () => { counter.n++; return { data: market, errors: {} } }
const studyBody = {
    opis: 'test syntetyczny',
    reguly: [
        { id: 'duza-luka-long', hipoteza: 'Po dużej luce w górę SMH rośnie do zamknięcia.', symbole: ['SMH'], kierunek: 'long', wejscie: 'otwarcie', wyjscie: { typ: 'zamkniecie', sesjePo: 0 }, warunki: { lukaAbs: { min: 2 } } },
        { id: 'short-codziennie', hipoteza: 'Short codziennie.', symbole: ['SMH'], kierunek: 'short', wejscie: 'otwarcie', wyjscie: { typ: 'zamkniecie', sesjePo: 0 } },
    ],
}

await test('badanie syntetyczne: reguła z prawdziwą zależnością przeżywa, short codziennie odpada; wynik powtarzalny', async () => {
    const counter = { n: 0 }
    const run = () => w.evaluateStudy(studyBody, { loadMarket: loadFake(counter), now: new Date('2026-11-21T12:00:00Z') })
    const first = await run()
    const [win, lose] = first.wyniki
    assert.equal(win.werdykt, 'przeżyła', win.niespelnione.join(' | '))
    assert.equal(win.niespelnione.length, 0)
    assert.ok(win.okresy.odkrycie.placebo >= first.progPlaceboOdkrycie && win.okresy.sprawdzenie.placebo >= 90)
    assert.equal(win.podokresy.filter(p => p.srednia > 0).length, 4)
    near(first.progPlaceboOdkrycie, 100 * (1 - 0.05 / 2))
    assert.equal(lose.werdykt, 'odpada')
    assert.ok(lose.niespelnione.length >= 3)
    // Podział okresów po dacie wejścia.
    assert.ok(win.okresy.odkrycie.n > 0 && win.okresy.sprawdzenie.n > 0)
    assert.equal(win.okresy.odkrycie.n + win.okresy.sprawdzenie.n, win.okresy.calosc.n)
    assert.equal(win.podokresy.reduce((s, p) => s + p.n, 0), win.n)
    assert.equal(win.rezimy.powyzejSma200.n + win.rezimy.ponizejSma200.n + win.rezimy.nieznany, win.n)
    assert.deepEqual(JSON.parse(JSON.stringify(await run())), JSON.parse(JSON.stringify(first)), 'te same ziarna, ten sam wynik')
    // Pierwsza reguła daje średnio ok. +4,7% netto na transakcję (5% brutto minus 0,2% kosztów).
    near(win.okresy.calosc.srednia, 1.05 * sell / buy - 1, 1e-6)
})

await test('rejestr: dopisywanie, niepowtarzanie tego samego hasha, pełny wynik w wzorce-badania/wyniki', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wzorce-test-'))
    try {
        const file = join(dir, 'moje-badanie.json')
        writeFileSync(file, JSON.stringify(studyBody))
        const lines = []
        const counter = { n: 0 }
        const options = { dir, loadMarket: loadFake(counter), now: new Date('2026-11-21T12:00:00Z'), print: text => lines.push(text) }
        const first = await w.testCommand([file, '--zapisz'], options)
        assert.equal(counter.n, 1)
        let registry = w.readRegistry(dir)
        assert.equal(registry.length, 2)
        assert.deepEqual(registry.map(e => e.id), ['duza-luka-long', 'short-codziennie'])
        assert.deepEqual(registry.map(e => e.werdykt), ['przeżyła', 'odpada'])
        assert.ok(registry.every(e => e.badanie === 'moje-badanie' && /^[0-9a-f]{64}$/.test(e.hashReguly) && e.at && e.regula && e.wynik.transakcje > 0))
        assert.deepEqual(w.registrySummary(registry).przezyly, 1)
        const stored = readdirSync(join(dir, 'wzorce-badania', 'wyniki'))
        assert.deepEqual(stored, ['moje-badanie-2026-11-21.json'])
        assert.equal(JSON.parse(readFileSync(join(dir, 'wzorce-badania', 'wyniki', stored[0]), 'utf8')).wyniki.length, 2)
        assert.ok(lines.join('\n').includes('Rejestr: przeżyło 1 z 2'))
        // Drugi raz: ten sam hash nie jest liczony ponownie, dane się nawet nie ładują.
        lines.length = 0
        await w.testCommand([file, '--zapisz'], options)
        assert.equal(counter.n, 1, 'nie liczy ponownie')
        assert.equal(w.readRegistry(dir).length, 2, 'rejestr bez zmian')
        const text = lines.join('\n')
        assert.match(text, /UWAGA duza-luka-long: identyczna reguła/)
        assert.match(text, /nie liczę jej drugi raz/)
        assert.match(text, /przeżyła \(z rejestru\)/)
        assert.deepEqual(readdirSync(join(dir, 'wzorce-badania', 'wyniki')), stored, 'nie dopisuje drugiego pliku wyniku')
        // Zmiana id i zdania hipotezy nie obchodzi rejestru; nowa reguła w tym samym pliku jest liczona raz.
        const renamed = { opis: 'inne', reguly: [
            { ...studyBody.reguly[0], id: 'zmieniona-nazwa', hipoteza: 'Inne zdanie.' },
            { id: 'nowa', hipoteza: 'Long codziennie.', symbole: ['SMH'], kierunek: 'long', wejscie: 'otwarcie', wyjscie: { typ: 'zamkniecie', sesjePo: 0 } },
            { id: 'nowa-kopia', hipoteza: 'To samo.', symbole: ['smh'], kierunek: 'long', wejscie: 'otwarcie', wyjscie: { typ: 'zamkniecie', sesjePo: 0 } },
        ] }
        const file2 = join(dir, 'drugie.json')
        writeFileSync(file2, JSON.stringify(renamed))
        lines.length = 0
        await w.testCommand([file2, '--zapisz'], options)
        registry = w.readRegistry(dir)
        assert.deepEqual(registry.map(e => e.id), ['duza-luka-long', 'short-codziennie', 'nowa'])
        assert.equal(counter.n, 2)
        assert.equal(w.registrySummary(registry).sprawdzone, 3)
        // Bez --zapisz nic nie trafia do rejestru, --przelicz liczy tylko do wglądu.
        const file3 = join(dir, 'trzecie.json')
        writeFileSync(file3, JSON.stringify({ opis: 'x', reguly: [{ ...studyBody.reguly[1], id: 'nowy-short', kierunek: 'z_luka' }] }))
        await w.testCommand([file3], options)
        assert.equal(w.readRegistry(dir).length, 3)
        lines.length = 0
        await w.testCommand([file, '--przelicz', '--json'], options)
        assert.equal(w.readRegistry(dir).length, 3)
        assert.equal(JSON.parse(lines.join('')).wyniki[0].duplikatPrzeliczony, true)
        // Polecenie rejestru.
        lines.length = 0
        const summary = w.registryCommand([], { dir, print: text => lines.push(text) })
        assert.equal(summary.sprawdzone, 3)
        // Zmiana względem v1: „nowa” (long codziennie) na tym syntetycznym rynku ma realny dodatni dryf, więc w v2 (bootstrap zamiast placebo) przeżywa.
        assert.match(lines[0], /sprawdzono 3 reguł, przeżyło 2 z 3/)
        assert.match(lines.join('\n'), /duza-luka-long/)
        assert.ok(first.zapisano.plik.endsWith('moje-badanie-2026-11-21.json'))
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

await test('odrzucona reguła z patrzeniem w przyszłość: błąd, brak pobierania danych i brak zapisu', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wzorce-test-'))
    try {
        const file = join(dir, 'zle.json')
        writeFileSync(file, JSON.stringify({ opis: 'zła', reguly: [{ ...studyBody.reguly[0], id: 'zla', wejscie: 'otwarcie', warunki: { ruchWczoraj: { min: 1, sesja: 'dzis' } } }] }))
        const counter = { n: 0 }
        await assert.rejects(() => w.testCommand([file, '--zapisz'], { dir, loadMarket: loadFake(counter), print: () => {} }), /patrzenie w przyszłość/)
        assert.equal(counter.n, 0)
        assert.deepEqual(w.readRegistry(dir), [])
        assert.ok(!existsSync(join(dir, 'wzorce-rejestr.jsonl')))
        await assert.rejects(() => w.testCommand([file, '--zle'], { dir, print: () => {} }), /Składnia/)
        await assert.rejects(() => w.testCommand([join(dir, 'nie-ma.json')], { dir, print: () => {} }), /Nie znaleziono pliku/)
        // Rejestr z uszkodzoną linią nie jest cicho ignorowany.
        writeFileSync(join(dir, 'wzorce-rejestr.jsonl'), '{"hashReguly":"a"}\nnie-json\n')
        assert.throws(() => w.readRegistry(dir), /uszkodzoną linię 2/)
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

// ---------------------------------------------------------------------------------------------
// Protokół v2: placebo zależne od typu reguły
// ---------------------------------------------------------------------------------------------

// Deterministyczny rynek od 2005: luka ±1% o losowym znaku; ruch od otwarcia do zamknięcia = edge × znak luki + szum.
function gapMarket({ edge, dayDrift = 0, gaps = true, seed = 7 }) {
    let state = seed
    const random = () => { state = (Math.imul(1664525, state) + 1013904223) >>> 0; return state / 4294967296 }
    const d = weekdays('2005-01-03', 5500)
    let previous = 100
    const series = d.map(date => {
        const sign = random() < 0.5 ? -1 : 1
        const open = previous * (gaps ? 1 + 0.01 * sign : 1)
        const close = open * (1 + dayDrift + edge * sign + (random() - 0.5) * 0.008)
        previous = close
        return { date, open, high: Math.max(open, close), low: Math.min(open, close), close }
    })
    return { SMH: w.prepareSeries('SMH', series, series) }
}
const evalOn = (market2, over) => w.evaluateRule(makeRule(over), market2, { ruleCount: 1, fee })

await test('v2: wersja protokołu i typ placebo wg reguły (z warunkami / kierunkowa / stały kierunek)', () => {
    assert.equal(w.protocol.version, 'v2')
    assert.equal(w.protocol.shuffleDraws, 5000)
    assert.equal(w.placeboMode(makeRule({ kierunek: 'long' })), 'nie-dotyczy')
    assert.equal(w.placeboMode(makeRule({ kierunek: 'short' })), 'nie-dotyczy')
    for (const kierunek of ['z_ruchem_wczoraj', 'przeciw_ruchowi_wczoraj', 'z_luka', 'przeciw_luce']) {
        assert.equal(w.placeboMode(makeRule({ kierunek })), 'tasowanie-kierunkow')
        assert.equal(w.placeboMode(makeRule({ kierunek, warunki: { dzienTygodnia: [1] } })), 'losowe-dni')
    }
    assert.equal(w.placeboMode(makeRule({ warunki: { smhPowyzejSma200: true } })), 'losowe-dni')
    const result = evalOn(gapMarket({ edge: 0.01 }), { kierunek: 'z_luka' })
    assert.equal(result.wersjaProtokolu, 'v2')
    assert.equal(w.shortResult(result).wersjaProtokolu, 'v2')
    assert.equal(w.shortResult(result).odkrycie.placeboTyp, 'tasowanie-kierunkow')
})

await test('v2: tasowanie kierunków: prawdziwa przewaga w kierunku daje wysoki percentyl, losowa reguła ok. 50', () => {
    const edge = gapMarket({ edge: 0.01 })
    const good = evalOn(edge, { kierunek: 'z_luka' })
    assert.equal(good.okresy.odkrycie.placeboTyp, 'tasowanie-kierunkow')
    assert.ok(good.okresy.odkrycie.placebo >= 99.9 && good.okresy.sprawdzenie.placebo >= 99.9, 'z_luka: ' + good.okresy.odkrycie.placebo)
    assert.equal(good.werdykt, 'przeżyła', good.niespelnione.join(' | '))
    const bad = evalOn(edge, { kierunek: 'przeciw_luce' })
    assert.ok(bad.okresy.odkrycie.placebo <= 0.1, 'przeciw luce: ' + bad.okresy.odkrycie.placebo)
    assert.equal(bad.werdykt, 'odpada')
    // Ruch niezależny od kierunku luki: percentyl blisko środka, werdykt odpada.
    const noise = evalOn(gapMarket({ edge: 0 }), { kierunek: 'z_luka' })
    assert.ok(noise.okresy.calosc.placebo > 10 && noise.okresy.calosc.placebo < 90, 'losowa reguła: ' + noise.okresy.calosc.placebo)
    assert.equal(noise.werdykt, 'odpada')
    // Bezpośrednio: deterministyczne ziarno i zachowana liczba longów i shortów.
    const trades = Array.from({ length: 40 }, (_, i) => ({ side: i % 3 ? 'long' : 'short', measureBy: { long: (i % 5) / 100, short: -(i % 5) / 100 } }))
    assert.equal(w.shufflePercentile(trades, 1000), w.shufflePercentile(trades, 1000))
    // Wszystkie kierunki takie same: tasowanie nic nie zmienia, remis = 50.
    assert.equal(w.shufflePercentile(trades.map(t => ({ ...t, side: 'long' })), 300), 50)
    assert.equal(w.shufflePercentile([], 100), null)
})

await test('v2: stały kierunek bez warunków: placebo nie dotyczy; liczy się dolna granica bootstrapu (odkrycie) i średnia (sprawdzenie)', () => {
    const drift = evalOn(gapMarket({ edge: 0, dayDrift: 0.006, gaps: false }), { kierunek: 'long' })
    assert.equal(drift.okresy.odkrycie.placeboTyp, 'nie-dotyczy')
    assert.equal(drift.okresy.odkrycie.placebo, null)
    assert.ok(drift.okresy.odkrycie.przedzial90[0] > 0)
    assert.equal(drift.werdykt, 'przeżyła', drift.niespelnione.join(' | '))
    const flat = evalOn(gapMarket({ edge: 0, dayDrift: 0, gaps: false }), { kierunek: 'long' })
    assert.ok(flat.okresy.odkrycie.przedzial90[0] < 0)
    assert.equal(flat.werdykt, 'odpada')
    assert.ok(flat.niespelnione.some(text => /odkrycie: dolna granica 90% przedziału bootstrapu/.test(text)))
    assert.ok(!flat.niespelnione.some(text => /placebo/.test(text)), 'żadnej wzmianki o placebo')
    // judge: dolna granica <= 0 przy dodatniej średniej odrzuca, w sprawdzeniu wystarcza średnia > 0 (bez placebo i bez przedziału).
    const fixed = () => {
        const r = okResult()
        for (const key of ['odkrycie', 'sprawdzenie']) Object.assign(r.okresy[key], { placebo: null, placeboTyp: 'nie-dotyczy' })
        r.okresy.odkrycie.przedzial90 = [0.0002, 0.002]
        r.okresy.sprawdzenie.przedzial90 = [-0.01, 0.01]
        return r
    }
    assert.deepEqual(w.judge(fixed(), 9), [])
    const zero = fixed()
    zero.okresy.odkrycie.przedzial90 = [0, 0.002]
    assert.match(w.judge(zero, 9).join(' | '), /dolna granica/)
    const none = fixed()
    none.okresy.odkrycie.przedzial90 = null
    assert.match(w.judge(none, 9).join(' | '), /brak przedziału bootstrapu/)
    const neg = fixed()
    neg.okresy.sprawdzenie.srednia = -0.001
    assert.match(w.judge(neg, 9).join(' | '), /sprawdzenie: średnia netto/)
})

await test('v2: reguła z warunkami nadal używa placebo z losowych dni z tym samym kierunkiem', () => {
    const m = gapMarket({ edge: 0.01 })
    const over = { kierunek: 'z_luka', warunki: { dzienTygodnia: [1, 2, 3] } }
    const result = evalOn(m, over)
    assert.equal(result.okresy.calosc.placeboTyp, 'losowe-dni')
    const run = w.runRule(m.SMH, makeRule(over), { fee })
    assert.equal(run.trades[0].measureBy, undefined, 'bez liczenia drugiego kierunku')
    const expected = w.placeboPercentile([group(run.pool.map(r => r.idx), run.pool.map(r => r.measure), run.trades.length)],
        run.trades.reduce((s, t) => s + t.measure, 0) / run.trades.length, 1)
    assert.equal(result.okresy.calosc.placebo, expected)
    assert.ok(run.trades.length < run.pool.length)
})

await test('rejestr: korekta dopisuje nowy werdykt, nie zwiększa licznika i liczy według najnowszego wpisu', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wzorce-test-'))
    try {
        const file = join(dir, 'korekta.json')
        writeFileSync(file, JSON.stringify(studyBody))
        const lines = []
        const counter = { n: 0 }
        const options = { dir, loadMarket: loadFake(counter), now: new Date('2026-11-21T12:00:00Z'), print: text => lines.push(text) }
        await w.testCommand([file, '--zapisz'], options)
        // Udajemy wpisy z protokołu v1: bez pola wersji, z błędnym werdyktem pierwszej reguły.
        const registryFile = join(dir, 'wzorce-rejestr.jsonl')
        const v1 = w.readRegistry(dir).map((event, i) => {
            const { wersjaProtokolu, ...rest } = event
            const { wersjaProtokolu: inner, ...wynik } = rest.wynik
            return { ...rest, wynik, werdykt: i === 0 ? 'odpada' : rest.werdykt }
        })
        writeFileSync(registryFile, v1.map(event => JSON.stringify(event)).join('\n') + '\n')
        assert.equal(w.registrySummary(w.readRegistry(dir)).przezyly, 0)
        // Bez --korekta: zachowanie jak dotąd, nic się nie zmienia, dane się nie ładują.
        counter.n = 0
        await w.testCommand([file, '--zapisz'], options)
        assert.equal(counter.n, 0)
        assert.equal(w.readRegistry(dir).length, 2)
        // Samo --korekta bez --zapisz: liczy do wglądu, nie dopisuje.
        await w.testCommand([file, '--korekta'], options)
        assert.equal(w.readRegistry(dir).length, 2)
        // --korekta --zapisz: dopisuje dwie korekty z odnośnikiem do poprzedniego wpisu.
        lines.length = 0
        const report = await w.testCommand([file, '--zapisz', '--korekta'], options)
        const registry = w.readRegistry(dir)
        assert.equal(registry.length, 4)
        assert.deepEqual(registry.slice(2).map(e => e.id), ['duza-luka-long', 'short-codziennie'])
        assert.ok(registry.slice(2).every(e => e.korekta === true && e.wersjaProtokolu === 'v2' && e.wynik.wersjaProtokolu === 'v2'))
        assert.equal(registry[2].poprzedni.wpis, 1)
        assert.equal(registry[2].poprzedni.werdykt, 'odpada')
        assert.equal(registry[2].poprzedni.wersjaProtokolu, 'v1')
        assert.equal(registry[2].werdykt, 'przeżyła')
        assert.equal(report.zapisano.korekty, 2)
        const summary = w.registrySummary(registry)
        assert.equal(summary.sprawdzone, 2, 'licznik liczy każdą regułę raz')
        assert.equal(summary.przezyly, 1, 'najnowszy werdykt, nie stary')
        assert.ok(lines.join('\n').includes('Rejestr: przeżyło 1 z 2'))
        // Ponowna korekta tego samego protokołu nic nie dopisuje.
        counter.n = 0
        await w.testCommand([file, '--zapisz', '--korekta'], options)
        assert.equal(counter.n, 0)
        assert.equal(w.readRegistry(dir).length, 4)
        // Nowa reguła razem z --korekta jest liczona jak zwykle (bez znacznika korekty).
        const file2 = join(dir, 'mieszane.json')
        writeFileSync(file2, JSON.stringify({ opis: 'm', reguly: [studyBody.reguly[0], { ...studyBody.reguly[1], id: 'nowa-z-luka', kierunek: 'z_luka' }] }))
        await w.testCommand([file2, '--zapisz', '--korekta'], options)
        const after = w.readRegistry(dir)
        assert.equal(after.length, 5)
        assert.equal(after[4].korekta, undefined)
        assert.equal(w.registrySummary(after).sprawdzone, 3)
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

console.log('\nZaliczono ' + passed + (process.exitCode ? ' (są błędy)' : ' testów'))
