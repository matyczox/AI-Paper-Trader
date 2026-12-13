import { existsSync } from 'node:fs'
import { download, indicators, json, marketData, path, stocks, tickers, observedStocks, researchSymbols } from './papier.mjs'
import { trialView } from './proby.mjs'
import { logEvent, errorText, readEvents, summarizeEvents, currentRun } from './zdarzenia.mjs'
import { regularOpen, sessionCutoff, isWeekday, nextDay, nextSession } from './sesje.mjs'
import { companies, instruments, kospiSymbol } from './obserwacja.mjs'
import { entryFeedback, feedback, planCommand, planUniverse, planView, readPlans, timeExitFeedback } from './plan-ai.mjs'
import { recentOptions, snapshotObservations } from './opcje.mjs'

const issuer = {
    MU: 'https://investors.micron.com/news',
    SNDK: 'https://investor.sandisk.com/news-releases',
    NBIS: 'https://nebius.com/newsroom',
    NVDA: 'https://investor.nvidia.com/news/',
    AMD: 'https://ir.amd.com/news-events/press-releases',
    AVGO: 'https://investors.broadcom.com/news-releases',
    MRVL: 'https://investor.marvell.com/news-events/press-releases',
    INTC: 'https://www.intc.com/news-events/press-releases',
}

const headlines = {
    MU: /\bmicron\b/i, SNDK: /\bsan\s?disk\b/i, NBIS: /\bnebius\b/i, NVDA: /\bnvidia\b/i,
    AMD: /\bAMD\b/i, AVGO: /\bbroadcom\b/i, MRVL: /\bmarvell\b/i, INTC: /\bintel\b/i,
    META: /\bmeta\b/i, MSFT: /\bmicrosoft\b/i,
}

const help = [
    'papier rynek                         Indeksy, lista spółek, sentyment i zmienność',
    'papier akcja MU                      Aktualna cena, dzienne wskaźniki i źródło',
    'papier historia MU --limit 20        OHLC i wolumen ostatnich zamkniętych sesji',
    'papier ryzyko --limit 63             VIX, VXN i historia Fear & Greed',
    'papier news MU NBIS --limit 6        Nagłówki z datą, wydawcą i linkiem (do 10 spółek)',
    'papier x [@konto lub link]           Odczytaj profil lub wpis na X. --zapisz zapisuje obserwacje opcyjne',
    'papier x-obserwuj @konto             Dodaj konto do lokalnych przeglądów',
    'papier x-lista                       Pokaż listę obserwowanych kont X',
    'papier opcje [MU] --limit 30         Zapisane alerty i komentarze opcyjne z X',
    'papier hyperliquid [@konto lub 0x]   Publiczne pozycje i wykonania Hyperliquid',
    'papier dzwignia MU NVDA [--json]      Adresy z pozycjami >1× w próbie Hyperliquid XYZ',
    'papier hl-obserwuj @konto 0x...      Podepnij publiczny adres do listy',
    'papier portfel [--json]              Stan głównego portfela AI',
    'papier intraday status | start      Stan lub uruchomienie portfela 5 min',
    'papier intraday wyceny [SYMBOL] [--odswiez]   P/E, rewizje EPS i przychodów oraz kurs spółek z pakietu Sola',
    'papier plan-ai zapisz <plik lub ->   Decyzje AI o wejściu, zmianie planu i wyjściu',
    'papier plan-ai rozlicz               Przelicz wykonanie planów z zamkniętych sesji',
    'papier plan-ai feedback              Wyniki, przyczyny wyjść i historia decyzji dla każdej wersji',
    'papier plan-ai horyzonty             Wyjścia po 1, 3 i 5 sesjach dla tych samych wejść',
    'papier plan-ai wejscia               Trafność kierunku i porównanie wykonania z otwarciem',
    'papier plan-ai sprawdz               Sprawdź w sesji, czy cena dotknęła zaplanowanego wejścia',
    'papier powtorka-5m <dane> <stan> <kontekst lub -> <tryb>   Powtórka papierowa na świecach 5 min',
    'papier plan-ai polityka <plik lub -> Zapisz propozycję instrukcji (nie zmienia bieżącej; wejście przez arenę)',
    'papier dziennik --limit 5            Dziennik ocen AI',
    'papier przeglad MU SNDK NBIS         Rynek, wybrane spółki, newsy i portfel',
    'papier edge MU SNDK NBIS --zapisz    Research, technika, SEC, newsy i Polymarket',
    'papier fundamenty MU NBIS            Roczne dane ze sprawozdań SEC',
    'papier filingi MU SNDK               Najnowsze raporty i komunikaty SEC',
    'papier wideo MU                      Publiczne materiały z kanału spółki',
    'papier material <adres YouTube>      Data, autor, opis i języki napisów filmu',
    'papier polymarket Micron earnings    Kontrakty, daty, bid/ask i płynność',
    'papier test MU                       Historyczny test bieżącego warunku cenowego',
    'papier test-kierunki [--zapisz]     Historyczne long/short z warunkiem SMH i bez niego',
    'papier wzorce test <plik> [--json] [--zapisz]   Sprawdź regułę (plik w wzorce-badania/) na 20 latach historii; --zapisz dopisuje do rejestru',
    'papier wzorce rejestr [--json]       Ile reguł sprawdzono i ile przeżyło (liczba prób)',
    'papier test-stop [MU SOXX] --zapisz  Długa historia reguły i mechanicznego stopa 2 × ATR',
    'papier panel                         Przelicz i wygeneruj dashboard HTML',
    'papier proby [--json]                Postęp prób A/B/C, rewizje cen i ocena B',
    'papier pakiet-oceny [--json]         Pakiet dla oceniającego (tylko odczyt): okazje do oceny, termin, analiza, rynek, pozycje, historia, szablon',
    'papier wariant lista                Pokaż odrębne wersje eksperymentalne strategii',
    'papier wariant nowy ID "hipoteza" [bazowy]   Utwórz roboczą kopię strategii z oddzielnym stanem',
    'papier arena nowy ID "hipoteza" "co zmieniam" [--wlasne-dane]   Pretendent: kopia wersji głównej do zmian',
    'papier arena start ID | stop ID "powód" | uruchom   Zamrożenie i start pretendenta, zatrzymanie, uruchomienie runnerów',
    'papier arena stan [--json] | lista | ocen   Stan areny, lista wersji, ocena sędziego (zapisuje świece, wyniki i rejestr areny)',
    'papier audyt-prob                    Sprawdź łańcuch SHA-256 i wersję reguł',
    'papier zdarzenia [--od D] [--do D] [--typ T] [--symbol S] [--run ID] [--limit N] [--json]   Dziennik zdarzeń (domyślnie 50 ostatnich z dziś i wczoraj)',
    'papier zdarzenia --podsumowanie [--od D] [--do D]   Liczby wg typu, błędy źródeł, dni roboczych bez uruchomienia panelu',
    'papier ocena <plik.json lub ->        Zapisz oceny AI z uzasadnieniem; wzór: papier pomoc ocena',
    'papier prognoza <plik.json lub ->     Zamroź prognozę, konsensus i założenia',
    'papier wynik-prognozy <plik lub ->    Rozlicz prognozę po publikacji',
    'Dodaj --json do polecenia odczytu, aby zwrócić dane JSON.',
].join('\n')

const usd = value => Number.isFinite(value) ? value.toFixed(2) : '—'
const percent = value => Number.isFinite(value) ? (value > 0 ? '+' : '') + (value * 100).toFixed(2) + '%' : '—'
const localTime = new Intl.DateTimeFormat('pl-PL', {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Warsaw',
})

function summarize(symbol, data) {
    return { symbol, ...indicators(data.bars), intraday: data.intraday,
        currency: data.currency, name: instruments[symbol]?.name, unit: instruments[symbol]?.unit ?? data.currency,
        source: data.source, issuer: issuer[symbol] ?? companies[symbol]?.issuer ?? null }
}

function riskData(data, limit = 1) {
    const volatilityIndex = key => data[key] ? {
        latest: data[key].series.at(-1),
        series: data[key].series.slice(-limit),
        source: data[key].source,
    } : null
    const fear = data['Fear & Greed']
    return {
        VIX: volatilityIndex('VIX'), VXN: volatilityIndex('VXN'),
        fear: fear ? { ...fear, series: fear.series.slice(-limit) } : null,
    }
}

export async function news(symbols, limit, now, { thematic = false } = {}) {
    const requests = await Promise.allSettled(symbols.map(async symbol => {
        const company = companies[symbol]
        const query = company?.currency === 'KRW' ? company.name : symbol
        const url = 'https://query1.finance.yahoo.com/v1/finance/search?q=' + encodeURIComponent(query) +
            '&quotesCount=0&newsCount=' + Math.min(30, Math.max(12, limit * 2))
        const items = JSON.parse(await download(url)).news
        if (!Array.isArray(items)) throw new Error('Brak listy wiadomości')
        return items.flatMap(item => {
            const { link, title, publisher, providerPublishTime, relatedTickers, uuid } = item
            if (!title || !publisher || !link?.startsWith('https://') ||
                !Number.isFinite(providerPublishTime) || providerPublishTime * 1000 > +now) return []
            const direct = (headlines[symbol] ?? company?.headline)?.test(title) ??
                title.toUpperCase().split(/\s+/).includes(symbol)
            if (!thematic && !direct && !relatedTickers?.includes(symbol)) return []
            return [{ id: uuid ?? link, url: link, title, publisher,
                publishedAt: new Date(providerPublishTime * 1000).toISOString(), symbols: [symbol],
                directSymbols: direct ? [symbol] : [] }]
        })
    }))
    const unique = new Map()
    const errors = {}
    for (const [i, response] of requests.entries()) {
        if (response.status !== 'fulfilled') {
            errors[symbols[i]] = 'Nie pobrano wiadomości'
            logEvent('blad', { where: 'news:' + symbols[i], message: errorText(response.reason) })
            continue
        }
        for (const item of response.value) {
            const previous = unique.get(item.id)
            if (previous) {
                previous.symbols.push(...item.symbols)
                previous.directSymbols.push(...item.directSymbols)
            } else unique.set(item.id, item)
        }
    }
    const groups = Object.fromEntries(symbols.filter(symbol => !errors[symbol]).map(symbol => [
        symbol, { source: 'https://finance.yahoo.com/quote/' + encodeURIComponent(symbol) + '/news/',
            issuer: issuer[symbol] ?? companies[symbol]?.issuer ?? null,
            items: [...unique.values()].filter(item => item.symbols.includes(symbol))
                .sort((a, b) => Number(b.directSymbols.includes(symbol)) - Number(a.directSymbols.includes(symbol)) ||
                    b.publishedAt.localeCompare(a.publishedAt)).slice(0, limit) },
    ]))
    return { groups, errors }
}

export async function marketNews(now) {
    const symbols = ['SPY', 'QQQ', 'SMH', '^TNX', 'CL=F', kospiSymbol]
    const { parseXml, child, textOf } = await import('./substack.mjs')
    const fed = 'https://www.federalreserve.gov/feeds/press_monetary.xml'
    const [market, releases] = await Promise.all([
        news(symbols, 4, now, { thematic: true }),
        Promise.resolve().then(async () => {
            const rss = child(parseXml(await download(fed)), 'rss')
            const root = rss && child(rss, 'channel')
            if (!root) throw new Error('Nieprawidłowy kanał RSS Fed')
            const value = (node, name) => textOf(child(node, name) ?? { parts: [] }).trim()
            return root.children.filter(node => node.name === 'item').flatMap(node => {
                const publishedAt = Date.parse(value(node, 'pubdate'))
                const title = value(node, 'title')
                const url = value(node, 'link')
                if (!Number.isFinite(publishedAt) || publishedAt > +now || !title ||
                    !url.startsWith('https://www.federalreserve.gov/')) return []
                return [{ id: url, url, title, publisher: 'Federal Reserve', publishedAt: new Date(publishedAt).toISOString() }]
            }).slice(0, 5)
        }).then(items => ({ items }), error => {
            logEvent('blad', { where: 'news:Fed', message: errorText(error) })
            return { error: 'Nie pobrano komunikatów Fed' }
        }),
    ])
    if (releases.error) market.errors.Fed = releases.error
    else market.groups.Fed = { source: fed, items: releases.items }
    return market
}

function printQuotes(rows) {
    if (!rows.length) {
        console.log('Brak notowań.')
        return
    }
    console.table(rows.map(q => ({
        Symbol: q.name ? q.name + ' · ' + q.symbol : q.symbol, Sesja: q.date,
        Zamknięcie: usd(q.close) + ' ' + q.unit,
        '1 sesja': percent(q.day), '20 sesji': percent(q.month), RSI: usd(q.rsi),
        SMA50: usd(q.sma50), SMA200: usd(q.sma200),
        Obrót: q.volumeRatio ? usd(q.volumeRatio) + '×' : '—',
        'Zmienność 20': percent(q.volatility20),
    })))
    const live = rows.filter(q => q.intraday).map(q => q.symbol + ' ' + usd(q.intraday.price) +
        ' ' + q.unit + ' (' + localTime.format(new Date(q.intraday.at)) + ')')
    if (live.length) console.log('W trakcie sesji · ' + live.join(' · '))
}

function printRisk(risk, history) {
    for (const symbol of ['VIX', 'VXN']) {
        const result = risk[symbol]
        console.log(symbol + ' · ' + (result ? result.latest.join(' · ') : 'brak danych'))
        if (history && result) console.table(result.series.map(([Sesja, Odczyt]) => ({ Sesja, Odczyt })))
    }
    const fear = risk.fear
    console.log('Fear & Greed · ' + (fear ?
        fear.value + '/100 · ' + fear.detail + ' · ' + (fear.secondary ? 'FGScore' : 'CNN') : 'brak danych'))
    if (history && fear?.series.length) {
        console.table(fear.series.map(([Sesja, Odczyt]) => ({ Sesja, Odczyt })))
    }
}

function printNews(feed) {
    for (const [symbol, group] of Object.entries(feed.groups)) {
        console.log('\n' + symbol + (group.issuer ? ' · Relacje inwestorskie ' + group.issuer : ''))
        if (!group.items.length) console.log('Brak dopasowanych wiadomości w źródle.')
        for (const item of group.items) {
            console.log(localTime.format(new Date(item.publishedAt)) + ' · ' + item.publisher + ' · ' + item.title)
            console.log('  ' + item.url)
        }
    }
    for (const [symbol, error] of Object.entries(feed.errors)) console.log(symbol + ' · ' + error)
}

const trialInputs = {
    // Plik może zawierać jeden obiekt albo tablicę; author jest wymagane w każdym wpisie, model tylko dla 'ai'.
    ocena: { symbol: 'MU', date: 'YYYY-MM-DD', author: 'ai', model: 'nazwa modelu (opcjonalnie)',
        action: 'long lub short lub cash', pPositive: 0.55, reason: 'Uzasadnienie oparte na źródłach', sources: ['https://example.com/'] },
    prognoza: { symbol: 'MU', metric: 'Skorygowany EPS', period: 'FY2027 Q1', unit: 'USD/akcję',
        low: 1, estimate: 2, high: 3, dueAt: 'YYYY-MM-DDTHH:mm:ssZ',
        consensus: { value: 2, at: 'YYYY-MM-DDTHH:mm:ssZ', source: 'https://example.com/' },
        thesis: { hbm: 'Założenie', nand: 'Założenie' }, reason: 'Uzasadnienie', sources: ['https://example.com/'] },
    'wynik-prognozy': { id: 'ID z polecenia proby --json', value: 2, source: 'https://example.com/' },
}

function printTrials(trials) {
    const { progress, targets } = trials
    const number = value => Number.isFinite(value) ? value.toFixed(4) : '—'
    console.log('Próby A/B/C · ' + trials.symbols.length + ' spółek · gotowość do rozstrzygnięcia B: ' + (progress.ready ? 'tak' : 'nie'))
    if (trials.variants?.length) {
        console.log('Konta · ' + trials.variants.map(row => row.name.split(' ')[0] + ' ' + usd(row.equity) + ' USD (' + percent(row.change) +
            ', wejść ' + row.trades + ')').join(' · '))
    }
    const eligible=progress.evidence
    console.log('Rozliczone okazje łącznie ' + progress.settled)
    if(eligible) console.log('Oceny do werdyktu ' + eligible.settled + '/' + targets.settled + ' · sesje ' + eligible.sessions + '/' + targets.sessions +
        ' · odrzucenia B ' + eligible.rejected + '/' + targets.rejected + ' · sesje z odrzuceniem ' + eligible.rejectedSessions + '/' + targets.rejectedSessions)
    console.log('Przyjęte ' + progress.accepted + ' (bez wejścia B z braku budżetu: ' + progress.acceptedUnfilled + ') · bez oceny ' +
        progress.unreviewed + ' · spóźnione ' + progress.late + ' · bez bety ' + progress.noBeta +
        ' · oceny bez migawki analizy ' + progress.withoutSnapshot)
    console.log('Sygnały ' + progress.signals + (trials.directional ? ' · long ' + progress.longs + ' · short ' + progress.shorts +
        ' · rozliczone decyzje w przeciwną stronę ' + progress.reversed : '') + ' · pozycje w toku ' + progress.open + ' · średnia nadwyżka po becie: przyjęte ' +
        percent(progress.acceptedExcess) + ', odrzucone ' + percent(progress.rejectedExcess))
    console.log('Zamrożone rozliczenia ' + trials.settlements + ' · rewizje dostawcy ' + trials.revisions.count)
    for (const row of trials.revisions.list.slice(-5)) {
        console.log('  ' + row.symbol + ' ' + row.date + ' · ' + row.field + ' · zamrożone ' + number(row.frozen) +
            ' · bieżące ' + number(row.current) + ' · iloraz ' + number(row.ratio))
    }
    console.log('Brier (pPositive wobec nadwyżki > 0) · AI ' + number(progress.brierAi))
    const evaluation = progress.evaluation
    if (!evaluation) {
        console.log('Ocena B: brak (potrzeba co najmniej 2 rozliczonych przyjętych i 2 odrzuconych z nadwyżką)')
    } else {
        console.log('Ocena B · różnica przyjęte − odrzucone ' + percent(evaluation.diff) + ' · p = ' + number(evaluation.pValue) +
            ' (' + evaluation.draws + ' losowań) · werdykt ' + (evaluation.verdict ?? 'brak (próba niegotowa)'))
        console.log('  bez jednej okazji (najgorszy przypadek) ' + percent(evaluation.leaveOneOut?.diff) + ' · bez wyników kwartalnych ' +
            percent(evaluation.diffWithoutEarnings) + ' · Brier ' + number(evaluation.brier) +
            ' wobec ' + number(evaluation.brierReference) + ' · skill ' + number(evaluation.brierSkill))
    }
    console.log('Pełny stan: papier proby --json')
}

// ---------- pakiet dla oceniającego (tylko odczyt rynek.json i analiza.json) ----------

// Czy rynek.json pochodzi z uruchomienia po ostatnim potwierdzonym zamknięciu: żaden dzień roboczy po jego cutoff,
// do bieżącego cutoff włącznie, nie może zostać pominięty.
function marketIsFresh(fileCutoff, now) {
    if (!fileCutoff) return false
    const current = sessionCutoff(now)
    for (let day = nextDay(fileCutoff); day <= current; day = nextDay(day)) if (isWeekday(day)) return false
    return true
}

const round = (value, digits = 4) => Number.isFinite(value) ? Math.round(value * 10 ** digits) / 10 ** digits : null
const distance = (close, average) => Number.isFinite(close) && Number.isFinite(average) && average > 0 ? round(close / average - 1) : null
const gauge = row => row ? { date: row.date, close: round(row.close, 2), day: round(row.day), month: round(row.month), rsi: round(row.rsi, 1),
    sma50: round(row.sma50, 2), sma200: round(row.sma200, 2), sma50Distance: distance(row.close, row.sma50),
    sma200Distance: distance(row.close, row.sma200), volumeRatio: round(row.volumeRatio, 2), volatility20: round(row.volatility20) } : null

function consensusOf(estimates) {
    if (!estimates?.periods?.length) return null
    const change = (current, past) => Number.isFinite(current) && Number.isFinite(past) && past !== 0 ? round((current - past) / Math.abs(past)) : null
    return { source: estimates.source, observedAt: estimates.observedAt, mode: estimates.mode, basisWarning: estimates.basisWarning ?? null,
        periods: estimates.periods.map(row => ({ period: row.period, current: row.current, analysts: row.analysts ?? null,
            revisions: Object.fromEntries([7, 30, 60, 90].map(days => [days + 'd', change(row.current, row.history?.[days])])),
            low: row.low ?? null, high: row.high ?? null,
            spread: Number.isFinite(row.low) && Number.isFinite(row.high) && row.current ? round((row.high - row.low) / Math.abs(row.current)) : null,
            revisionsUp: { d7: row.revisionsUp7 ?? null, d30: row.revisionsUp30 ?? null },
            revisionsDown: { d7: row.revisionsDown7 ?? null, d30: row.revisionsDown30 ?? null } })) }
}

function researchOf(report, symbol, now, marketCutoff) {
    const row = report?.research?.[symbol]
    if (!row) return { research: null, ageHours: report ? round((+now - Date.parse(report.at)) / 3_600_000, 1) : null,
        note: report ? 'Brak wpisu badawczego dla ' + symbol + ' w analiza.json (spółki w analizie: ' + (report.symbols ?? []).join(', ') + ').' :
            'Brak analiza.json. Uruchom papier edge --zapisz.' }
    const annual = row.fundamentals?.annual
    const value = name => annual?.values?.[name]?.value ?? null
    const age = round((+now - Date.parse(report.at)) / 3_600_000, 1)
    const stale = report.cutoff < marketCutoff
    return { ageHours: age, note: stale ? 'Analiza oparta na sesji do ' + report.cutoff + ', starszej niż rynek (' + marketCutoff + '). Uruchom papier edge --zapisz.' : null,
        research: {
            at: report.at, cutoff: report.cutoff,
            consensus: consensusOf(row.estimates),
            filings: (row.filings?.rows ?? []).slice(0, 5).map(item => ({ form: item.form, filingDate: item.filingDate, items: item.items, url: item.url })),
            fundamentals: annual ? { periodEnd: annual.end, filed: annual.filed, source: annual.source, revenue: value('revenue'), income: value('income'),
                cfo: value('cfo'), capex: value('capex'), cash: value('cash'), inventory: value('inventory'), eps: value('eps') } : null,
            signal: row.signals ?? null,
            evidence: (row.datedEvidence ?? []).slice(0, 6),
            calendar: (report.calendar ?? []).filter(item => item.symbol === symbol || item.symbol === 'Rynek'),
        } }
}

function decisionContext(market, report, until) {
    const known = value => Date.parse(value) <= until
    const trimNews = feed => Object.fromEntries(Object.entries(feed?.groups ?? {}).map(([key, group]) => [key, {
        source: group.source, issuer: group.issuer,
        items: group.items.filter(item => known(item.publishedAt)).slice(0, 4)
            .map(({ title, publisher, url, publishedAt, symbols }) => ({ title, publisher, url, publishedAt, symbols })),
    }]))
    const headlineFeed = report?.news ?? (known(market.updated) ? market.latestNews : null)
    const optionSignals = [...new Map([
        ...recentOptions(null, 60).filter(row => known(row.recordedAt)),
        ...snapshotObservations(report?.social),
    ].filter(row => known(row.publishedAt)).map(row => [row.id, row])).values()]
        .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt)).slice(0, 20)
    return {
        availableAt: report?.availableAt ?? report?.at ?? null,
        companies: trimNews(headlineFeed),
        newsReactions: Object.fromEntries(Object.entries(report?.research ?? {})
            .filter(([, row]) => row.newsReactions).map(([symbol, row]) => [symbol, row.newsReactions])),
        capital: Object.fromEntries(Object.entries(report?.research ?? {})
            .filter(([, row]) => row.capital).map(([symbol, row]) => [symbol, row.capital])),
        perps: known(report?.perps?.observedAt) ? { venue: report.perps.venue, observedAt: report.perps.observedAt,
            source: report.perps.source, method: report.perps.method } : null,
        optionSignals,
        headlines: trimNews(report?.marketNews),
        calendar: (report?.calendar ?? []).filter(event => event.symbol === 'Rynek'),
        social: (report?.social?.accounts ?? []).flatMap(account => account.posts.filter(post => known(post.publishedAt))
            .slice(0, 3).map(post => ({ handle: account.handle, publishedAt: post.publishedAt, url: post.url,
                text: post.text.slice(0, 600), optionObservation: post.optionObservation }))),
        substack: (report?.substack?.accounts ?? []).flatMap(account => account.posts
            .filter(post => known(post.publishedAt) && known(post.fetchedAt)).slice(0, 2)
            .map(({ title, url, publishedAt }) => ({ handle: account.handle, title, url, publishedAt }))),
        videos: Object.values(report?.videos ?? {}).flatMap(group => group.items
            .filter(item => known(item.publishedAt)).slice(0, 2).map(item => ({ ...item, channel: group.channel }))),
        prediction: (report?.prediction ?? []).filter(feed => known(feed.observedAt)),
        hyperliquid: known(report?.hyperliquid?.at) ? report.hyperliquid : null,
        errors: { companies: headlineFeed?.errors ?? {}, headlines: report?.errors?.marketNews ?? {},
            social: report?.social?.errors ?? {}, substack: report?.substack?.errors ?? {},
            videos: report?.errors?.videos ?? {}, prediction: report?.errors?.prediction ?? {} },
    }
}

function buildReviewPackage(market, report, now) {
    const trials = trialView(market?.trials)
    if (!trials) throw new Error('Najpierw uruchom papier panel.')
    const warnings = []
    const lastSession = market.market?.SPY?.date ?? market.cutoff
    const fresh = marketIsFresh(market.cutoff, now)
    if (!fresh) warnings.push('rynek.json nie pochodzi z uruchomienia po ostatnim potwierdzonym zamknięciu (cutoff ' + (market.cutoff ?? '?') +
        ', bieżący ' + sessionCutoff(now) + '). Najpierw uruchom papier panel.')
    const deadlineMs = regularOpen(nextSession(lastSession))
    const expired = +now >= deadlineMs
    if (expired) warnings.push('Termin ' + new Date(deadlineMs).toISOString() + ' już minął, więc ocena byłaby wsteczna. Uruchom papier panel.')
    const knownThrough = Math.min(+now, deadlineMs - 1)
    const knownReport = Date.parse(report?.availableAt ?? report?.at) <= knownThrough ? report : null
    if (report && !knownReport) warnings.push('Migawka analizy powstała po granicy dostępnych informacji.')
    const context = decisionContext(market, knownReport, knownThrough)
    const rows = trials.opportunities ?? []
    const candidates = rows.filter(row => row.signal && row.phase === 'oczekuje' && !row.nextOpen)
    const pending = expired ? [] : candidates.map(row => {
        const { research, ageHours, note } = researchOf(knownReport, row.symbol, now, market.cutoff)
        return { symbol: row.symbol, date: row.date, deadline: new Date(regularOpen(nextSession(row.date))).toISOString(),
            direction: row.direction ?? 'long', actions: trials.directional ? ['long','short','cash'] : ['long','cash'],
            observation: { close: row.close, priorHigh: row.priorHigh, priorLow: row.priorLow ?? null, sectorChange: round(row.sectorChange), beta63: round(row.beta63), observedAt: row.observedAt },
            technicals: gauge(market.market?.[row.symbol]), research, researchAgeHours: ageHours, researchNote: note,
            headlines: context.companies[row.symbol]?.items ?? [],
            assessed: { ai: Boolean(row.assessment) } }
    })
    const sessions = (market.market?.SPY?.series ?? []).map(point => point[0])
    const openPositions = rows.filter(row => row.phase === 'otwarte').map(row => {
        const index = sessions.indexOf(row.entry?.day)
        return { symbol: row.symbol, signalDate: row.date, entryDay: row.entry?.day ?? null,
            session: index >= 0 ? sessions.length - index : null, of: trials.holdSessions ?? 5,
            direction: row.direction ?? 'long', actions: row.actions ?? null,
            filter: row.filter ?? null }
    })
    const settled = rows.filter(row => row.signal && row.phase === 'zamkniete')
        .sort((a, b) => b.date.localeCompare(a.date) || a.symbol.localeCompare(b.symbol)).slice(0, 40)
    const level = symbol => {
        const series = market[symbol]?.series ?? []
        return series.length ? { date: series.at(-1)[0], value: series.at(-1)[1] } : null
    }
    const breadth = trials.symbols.filter(symbol => market.market?.[symbol]?.sma50 && market.market[symbol].date === market.market.SPY?.date)
    const indexQuote = symbol => market.market?.[symbol] ?? (symbol === kospiSymbol ? knownReport?.regime?.kospi : null)
    const template = pending.length ? pending.map(item => ({ symbol: item.symbol, date: item.date, author: 'ai', model: 'nazwa modelu',
        action: item.actions.join(' lub '), pPositive: 0.5, reason: 'Dwa do czterech zdań z tym, co zmieniłoby decyzję', sources: ['https://...'] })) :
        [{ symbol: 'MU', date: 'RRRR-MM-DD', author: 'ai', model: 'nazwa modelu', action: trials.directional ? 'long lub short lub cash' : 'long lub cash', pPositive: 0.5,
            reason: 'Uzasadnienie', sources: ['https://...'] }]
    return {
        at: now.toISOString(), deadline: new Date(deadlineMs).toISOString(), fresh, warnings,
        marketUpdated: market.updated ?? null, cutoff: market.cutoff ?? null,
        pending,
        market: {
            indices: Object.fromEntries(['SPY', 'QQQ', 'SMH', kospiSymbol].map(symbol => {
                const q = indexQuote(symbol)
                return [symbol, q ? { date: q.date, day: round(q.day), rsi: round(q.rsi, 1),
                    sma50Distance: distance(q.close, q.sma50), sma200Distance: distance(q.close, q.sma200) } : null]
            })),
            vix: level('VIX'), vxn: level('VXN'),
            fearGreed: market.fear ? { value: market.fear.value, label: market.fear.label, date: market.fear.date } : null,
            breadth: { above50: breadth.filter(symbol => market.market[symbol].close > market.market[symbol].sma50).length, of: breadth.length },
        },
        context,
        openPositions,
        history: { settled: settled.map(row => ({ symbol: row.symbol, date: row.date, direction: row.direction ?? 'long', action: row.actions?.research ?? null, decision: row.filter ?? null,
            pPositive: row.assessment?.pPositive ?? null, betaAdjusted: round(row.excess?.betaAdjusted) })),
            brierAi: trials.progress?.brierAi ?? null },
        template,
    }
}

function printReviewPackage(pack) {
    const time = value => value ? localTime.format(new Date(value)) : '—'
    if (!pack.pending.length) {
        console.log('Brak okazji do oceny' + (pack.warnings.length ? ' (uwaga: ' + pack.warnings.join(' ') + ')' : '') + '.')
        return
    }
    console.log('Pakiet oceny · ' + time(pack.at) + ' · termin oceny (regularne otwarcie) ' + time(pack.deadline) + ' (czas warszawski) · rynek świeży: ' + (pack.fresh ? 'tak' : 'NIE'))
    for (const warning of pack.warnings) console.log('UWAGA: ' + warning)
    const m = pack.market
    console.log('Rynek · ' + ['SPY', 'QQQ', 'SMH'].map(symbol => m.indices[symbol] ? symbol + ' ' + percent(m.indices[symbol].day) + ' RSI ' + usd(m.indices[symbol].rsi) +
        ' SMA50 ' + percent(m.indices[symbol].sma50Distance) + ' SMA200 ' + percent(m.indices[symbol].sma200Distance) : symbol + ' brak').join(' | '))
    console.log('       VIX ' + (m.vix?.value ?? '—') + ' · VXN ' + (m.vxn?.value ?? '—') + ' · Fear & Greed ' + (m.fearGreed ? m.fearGreed.value + ' ' + m.fearGreed.label : '—') +
        ' · nad SMA50 ' + m.breadth.above50 + '/' + m.breadth.of)
    if (m.indices[kospiSymbol]) console.log('KOSPI · ' + m.indices[kospiSymbol].date + ' · ' + percent(m.indices[kospiSymbol].day))
    for (const [topic, group] of Object.entries(pack.context.headlines)) {
        const item = group.items[0]
        if (item) console.log(topic + ' · ' + time(item.publishedAt) + ' · ' + item.title + ' · ' + item.url)
    }
    console.log('\nDo oceny (' + pack.pending.length + ')')
    for (const item of pack.pending) {
        const o = item.observation, t = item.technicals
        console.log('\n' + item.symbol + ' · ' + item.direction.toUpperCase() + ' · ' + item.date + ' · zamknięcie ' + usd(o.close) +
            ' wobec ' + (item.direction === 'short' ? 'minimum ' + usd(o.priorLow) : 'maksimum ' + usd(o.priorHigh)) +
            ' · SMH ' + percent(o.sectorChange) + ' · beta63 ' + usd(o.beta63) +
            ' · oceniono: AI ' + (item.assessed.ai ? 'tak' : 'nie') + '')
        if (t) console.log('  technika · RSI ' + usd(t.rsi) + ' · SMA50 ' + percent(t.sma50Distance) + ' · SMA200 ' + percent(t.sma200Distance) + ' · 20 sesji ' + percent(t.month) +
            ' · obrót ' + (t.volumeRatio ?? '—') + '×')
        for (const h of item.headlines.slice(0, 2)) console.log('  ' + time(h.publishedAt) + ' · ' + h.title + ' · ' + h.url)
        const r = item.research
        if (!r) console.log('  analiza · ' + item.researchNote)
        else {
            console.log('  analiza · wiek ' + item.researchAgeHours + ' h (sesja do ' + r.cutoff + ')' + (item.researchNote ? ' · ' + item.researchNote : ''))
            for (const p of r.consensus?.periods ?? []) {
                console.log('  konsensus ' + p.period + ' · ' + p.current + ' · analityków ' + (p.analysts ?? '—') + ' · rewizje 7/30/90 d ' +
                    [p.revisions['7d'], p.revisions['30d'], p.revisions['90d']].map(percent).join(' ') + (p.spread === null ? '' : ' · rozrzut ' + percent(p.spread)))
            }
            for (const f of r.filings.slice(0, 3)) console.log('  SEC · ' + f.filingDate + ' · ' + f.form + (f.items?.length ? ' ' + f.items.join(',') : '') + ' · ' + f.url)
            if (r.fundamentals) console.log('  fundamenty · rok do ' + r.fundamentals.periodEnd + ' · przychody ' + (r.fundamentals.revenue / 1e9).toFixed(1) +
                ' mld · CFO ' + (r.fundamentals.cfo / 1e9).toFixed(1) + ' mld · nakłady ' + (r.fundamentals.capex / 1e9).toFixed(1) + ' mld USD')
            for (const c of r.calendar) console.log('  kalendarz · ' + c.date + ' · ' + c.text)
        }
    }
    if (pack.openPositions.length) {
        console.log('\nOtwarte pozycje prób · ' + pack.openPositions.map(p => p.symbol + ' (wejście ' + p.entryDay + ', sesja ' + (p.session ?? '?') + '/' + p.of + ')').join(' · '))
    }
    console.log('\nHistoria (rozliczone, AI) · ' + pack.history.settled.length + ' okazji · Brier AI ' + (pack.history.brierAi === null ? '—' : pack.history.brierAi.toFixed(4)))
    for (const row of pack.history.settled.slice(0, 10)) {
        console.log('  ' + row.date + ' ' + row.symbol + ' · ' + (row.decision ?? '—') + ' · p ' + (row.pPositive ?? '—') + ' · nadwyżka ' + percent(row.betaAdjusted))
    }
    console.log('\nWzór wpisu dla papier ocena (pełny wzór: papier pakiet-oceny --json, pole template):')
    console.log(JSON.stringify(pack.template[0], null, 2))
}

function reviewPackageCommand(args) {
    const options = args.filter(arg => arg !== '--json')
    if (options.length && (options.length !== 2 || options[0] !== '--analiza')) {
        throw new Error('Składnia: papier pakiet-oceny [--json] [--analiza <plik lub ->]')
    }
    const report = options.length ? json(options[1] === '-' ? 0 : options[1]) :
        existsSync(path('analiza.json')) ? json(path('analiza.json')) : null
    if (!existsSync(path('rynek.json'))) throw new Error('Najpierw uruchom papier panel.')
    const market = json(path('rynek.json'))
    const now = new Date()
    const pack = buildReviewPackage(market, report, now)
    const book = readPlans(json, path)
    const universe = planUniverse(observedStocks)
    const knownReport = Date.parse(report?.availableAt ?? report?.at) <= +now ? report : null
    pack.planAi = { ...planView(book, universe), feedback: feedback(book), timeExits: timeExitFeedback(book), entryComparison: entryFeedback(book),
        market: { ...pack.market, regime: knownReport?.regime ?? null },
        context: decisionContext(market, knownReport, +now),
        research: Object.fromEntries(universe.map(symbol => [symbol,
            researchOf(knownReport, symbol, now, market.market?.SPY?.date ?? market.cutoff)])),
        quotes: Object.fromEntries(universe.map(symbol => {
            const cached = market.market?.[symbol]
            const current = knownReport?.research?.[symbol]?.daily
            const quote = current && (!cached || current.date >= cached.date) ? current : cached
            const technicals = knownReport?.research?.[symbol]?.technicals
            const aligned = quote && technicals?.date === quote.date ? technicals : null
            return [symbol, quote ? { ...gauge(quote), atr14: round(aligned?.atr14, 2), atrPct: round(aligned?.atrPct),
                dayHigh: round(quote.high, 2), dayLow: round(quote.low, 2),
                previousHigh: round(quote.previousHigh, 2), previousLow: round(quote.previousLow, 2),
                priceArchive: quote === current ? knownReport?.research?.[symbol]?.dailyArchive : undefined } : null]
        })),
    }
    if (args.includes('--json')) console.log(JSON.stringify(pack, null, 2))
    else printReviewPackage(pack)
}

const eventTime = new Intl.DateTimeFormat('pl-PL', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'Europe/Warsaw' })
const eventSyntax = 'Składnia: papier zdarzenia [--od RRRR-MM-DD] [--do RRRR-MM-DD] [--typ nazwa] [--symbol SYM] [--run id] [--limit 1–5000] [--json] | papier zdarzenia --podsumowanie [--od ...] [--do ...]'
const compact = value => {
    const text = typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value)
    return text.length > 80 ? text.slice(0, 77) + '...' : text
}
const briefFields = {
    uruchomienie: e => e.command + (e.args?.length ? ' ' + e.args.join(' ') : ''),
    koniec: e => e.status + ' · ' + e.ms + ' ms' + (e.error ? ' · ' + e.error : ''),
    zrodlo: e => e.name + (e.symbol ? ' ' + e.symbol : e.host ? ' ' + e.host + (e.path ?? '') : '') + ' · ' + (e.ok ? 'ok' : 'BŁĄD ' + (e.error ?? '')) + ' · ' + e.ms + ' ms' +
        (e.bars !== undefined ? ' · świec ' + e.bars : ''),
    rynek: e => 'cutoff ' + e.cutoff + ' · VIX ' + (e.vix?.value ?? '—') + ' · F&G ' + (e.fear?.value ?? '—') +
        ' · nad SMA50 ' + e.breadth?.above50 + '/' + e.breadth?.count + ' · błędy ' + Object.keys(e.errors ?? {}).length,
    migawka_rynku: e => e.file,
    analiza: e => e.file + ' · ' + (e.symbols ?? []).join(','),
    stan_prob: e => 'rozliczone ' + e.progress?.settled + ' · sygnały ' + e.progress?.signals + ' · w toku ' + e.progress?.open +
        (e.waitingFor ? ' · czeka na ' + e.waitingFor : ''),
    blad: e => e.where + ' · ' + e.message,
}
function briefEvent(event) {
    const { at, run, type, ...fields } = event
    const known = briefFields[type]
    const body = known ? known(event) : Object.entries(fields).map(([key, value]) => key + '=' + compact(value)).join(' ')
    return eventTime.format(new Date(at)) + ' · ' + type + ' · ' + body
}

function printSummary(summary) {
    console.log('Zakres: ' + (summary.range ? summary.range.from + ' – ' + summary.range.to : 'brak zdarzeń') + ' (UTC)')
    console.log('Zdarzeń: ' + summary.events + ' · uruchomień: ' + summary.runs + ' (zakończonych ' + summary.finished +
        ', z błędem ' + summary.failedRuns + ') · zdarzeń typu błąd: ' + summary.errorEvents)
    console.log('Według typu:')
    for (const [type, count] of Object.entries(summary.byType).sort((a, b) => b[1] - a[1])) console.log('  ' + type.padEnd(18) + count)
    console.log('Żądania do źródeł (odsetek nieudanych):')
    for (const [name, row] of Object.entries(summary.sources).sort()) {
        console.log('  ' + name.padEnd(18) + row.failed + '/' + row.total + ' (' + row.failedPercent + '%)')
    }
    console.log('Dni robocze bez uruchomienia panelu: ' + (summary.workdaysWithoutPanel.length ? summary.workdaysWithoutPanel.join(', ') : 'brak'))
}

function eventsCommand(args) {
    const options = {}
    let json = false, summary = false
    const day = (value, name) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(value ?? '') || Number.isNaN(Date.parse(value + 'T00:00:00Z')) ||
            new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) !== value) throw new Error(name + ' wymaga daty RRRR-MM-DD. ' + eventSyntax)
        return value
    }
    for (let i = 0; i < args.length; i++) {
        const name = args[i]
        if (name === '--json') json = true
        else if (name === '--podsumowanie') summary = true
        else if (name === '--od') options.from = day(args[++i], '--od')
        else if (name === '--do') options.to = day(args[++i], '--do')
        else if (name === '--typ') options.type = args[++i]
        else if (name === '--symbol') options.symbol = args[++i]?.toUpperCase()
        else if (name === '--run') options.run = args[++i]
        else if (name === '--limit') {
            options.limit = Number(args[++i])
            if (!Number.isInteger(options.limit) || options.limit < 1 || options.limit > 5000) throw new Error('Limit musi być w zakresie 1–5000.')
        } else throw new Error('Nieznana opcja: ' + name + '. ' + eventSyntax)
    }
    for (const key of ['type', 'symbol', 'run']) if (key in options && !options[key]) throw new Error('Brak wartości opcji. ' + eventSyntax)
    if (options.from && options.to && options.from > options.to) throw new Error('--od nie może być późniejsze niż --do.')
    if (summary) {
        const events = readEvents({ from: options.from, to: options.to, type: options.type, symbol: options.symbol, run: options.run })
        const result = summarizeEvents(events, options)
        if (json) console.log(JSON.stringify({ ...result, skippedLines: events.skipped }, null, 2))
        else {
            printSummary(result)
            if (events.skipped) console.log('Pominięte uszkodzone linie: ' + events.skipped)
        }
        return
    }
    // Domyślnie: dziś i wczoraj (UTC), 50 ostatnich; wskazanie --run szuka we wszystkich dniach.
    if (!options.from && !options.to && !options.run) {
        options.from = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)
    }
    options.limit ??= 50
    // Bieżące uruchomienie (samo polecenie zdarzenia) nie jest interesującym wynikiem.
    const raw = readEvents({ ...options, limit: undefined })
    const events = raw.filter(event => options.run || event.run !== currentRun()).slice(-options.limit)
    if (json) console.log(JSON.stringify(events, null, 2))
    else {
        if (!events.length) console.log('Brak zdarzeń dla podanych warunków.')
        for (const event of events) console.log(briefEvent(event))
        if (raw.skipped) console.log('Pominięte uszkodzone linie: ' + raw.skipped)
    }
}

export { buildReviewPackage, decisionContext, marketIsFresh, nextSession }

export async function readCommand(args) {
    const [command = 'pomoc', ...rest] = args
    if (['pomoc', '--help', '-h'].includes(command)) {
        if (Object.hasOwn(trialInputs, rest[0])) {
            console.log(JSON.stringify(trialInputs[rest[0]], null, 2))
        } else console.log(help)
        return
    }
    if (command === 'zdarzenia') return eventsCommand(rest)
    if (command === 'wariant') {
        const { variantCommand } = await import('./warianty.mjs')
        return variantCommand(rest)
    }
    if (command === 'pakiet-oceny') return reviewPackageCommand(rest)
    if (command === 'dziennik') return eventsCommand(['--typ','ocena', ...rest])
    if (command === 'plan-ai') return planCommand(rest)
    if (command === 'portfel') {
        if (rest.some(arg => arg !== '--json')) throw new Error('Składnia: papier portfel [--json]')
        if (existsSync(path('portfel-5m.json'))) {
            const live=json(path('portfel-5m.json')).view
            if (rest.length) console.log(JSON.stringify(live,null,2))
            else console.log('Główny portfel 5 min · '+usd(live.equity)+' USD · wolne '+usd(live.free)+' USD · '+live.status)
            return
        }
        const view = planView(readPlans(json, path), planUniverse(observedStocks))
        if (rest.length) console.log(JSON.stringify(view, null, 2))
        else console.log('Portfel AI · ' + usd(view.equity) + ' USD · wolne ' + usd(view.availableUsd) +
            ' USD · otwarte ' + view.open.length + ' · plany ' + view.planned.length)
        return
    }
    if (command === 'proby') {
        if (rest.some(arg => arg !== '--json')) throw new Error('Składnia: papier ' + command + ' [--json]')
        const result = trialView(json(path('rynek.json')).trials)
        if (!result) throw new Error('Najpierw uruchom papier panel.')
        if (rest.length) console.log(JSON.stringify(result, null, 2))
        else printTrials(result)
        return
    }
    const counts = { rynek: 0, akcja: 1, historia: 1, ryzyko: 0, news: 10, przeglad: 10 }
    if (!Object.hasOwn(counts, command)) throw new Error('Nieznana komenda. Wpisz papier pomoc.')
    const outputJson = rest.includes('--json')
    let limit = ({ historia: 20, ryzyko: 63, news: 6, przeglad: 4 })[command]
    const symbols = []
    for (let i = 0; i < rest.length; i++) {
        if (rest[i] === '--json') continue
        if (rest[i] === '--limit' && limit !== undefined) {
            limit = Number(rest[++i])
            if (!Number.isInteger(limit) || limit < 1 || limit > 250) throw new Error('Limit musi być w zakresie 1–250.')
            continue
        }
        const symbol = rest[i].toUpperCase()
        if (!/^\^?[A-Z0-9][A-Z0-9.=-]{0,13}$/.test(symbol)) throw new Error('Nieprawidłowy symbol lub opcja: ' + rest[i])
        if (!symbols.includes(symbol)) symbols.push(symbol)
    }
    if ((['akcja', 'historia'].includes(command) && symbols.length !== 1) || symbols.length > counts[command]) {
        throw new Error('Nieprawidłowa liczba symboli. Wpisz papier pomoc.')
    }
    if (!symbols.length && ['przeglad', 'news'].includes(command)) symbols.push(...researchSymbols)

    const now = new Date()
    const needsMarket = ['rynek', 'przeglad'].includes(command)
    const includeRisk = needsMarket || command === 'ryzyko'
    const pullSymbols = needsMarket ? [...tickers, ...symbols] :
        ['akcja', 'historia'].includes(command) ? symbols : []

    const needsNews = ['news', 'przeglad'].includes(command)
    const [socialReader, hyperReader] = command === 'przeglad' ?
        await Promise.all([import('./x.mjs'), import('./hiper.mjs')]) : []
    const [market, feed, social, hyperliquid] = await Promise.all([
        (pullSymbols.length || includeRisk) ? marketData(pullSymbols, now, includeRisk) : null,
        needsNews ? news(symbols, Math.min(limit, 30), now) : null,
        socialReader ? socialReader.watchX(now) : null,
        hyperReader ? hyperReader.watchHyperliquid(5) : null,
    ])
    const raw = market?.data ?? {}
    const report = { updatedAt: now.toISOString() }
    if (market) {
        report.sessionCutoff = market.cutoff
        report.errors = market.errors
    }
    if (needsMarket || ['akcja', 'historia'].includes(command)) {
        const rows = [...new Set(pullSymbols)].filter(symbol => raw[symbol])
        report.quotes = rows.map(symbol => summarize(symbol, raw[symbol]))
    }
    if (command === 'historia' && raw[symbols[0]]) report.bars = raw[symbols[0]].bars.slice(-limit)
    if (includeRisk) report.risk = riskData(raw, command === 'ryzyko' ? limit : 1)
    if (command === 'przeglad' && existsSync(path('rynek.json'))) report.trials = trialView(json(path('rynek.json')).trials)
    if (feed) report.news = feed
    if (social) report.social = social
    if (hyperliquid) report.hyperliquid = hyperliquid

    if (outputJson) {
        console.log(JSON.stringify(report, null, 2))
    } else {
        if (report.quotes) printQuotes(report.quotes)
        if (command === 'akcja' && report.quotes.length) {
            const q = report.quotes[0]
            console.log('Maksimum ostatniej i poprzedniej sesji · ' + usd(q.high) + ' / ' + usd(q.previousHigh) + ' ' + q.unit)
            console.log(q.source)
            if (q.issuer) console.log(q.issuer)
        }
        if (report.bars) console.table(report.bars)
        if (report.risk) printRisk(report.risk, command === 'ryzyko')
        if (report.trials) printTrials(report.trials)
        if (report.news) printNews(report.news)
        if (report.social?.handles.length) socialReader.printFeed(report.social, 2)
        if (report.hyperliquid?.accounts.length || report.hyperliquid?.error) hyperReader.printHyper(report.hyperliquid)
        for (const [name, problem] of Object.entries(report.errors ?? {})) console.log(name + ' · ' + problem)
    }

    const noMarket = market && Object.keys(raw).length === 0
    const noNews = feed && Object.keys(feed.groups).length === 0
    if ((noMarket && !feed) || (noNews && !market)) process.exitCode = 1
}
