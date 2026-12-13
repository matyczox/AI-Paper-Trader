import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { borrowFraction, directionalReturn, fillPrice, sides } from './kierunek.mjs'
import { isWeekday, nyDate, regularOpen, regularClose, sessionCutoff } from './sesje.mjs'
import { companies } from './obserwacja.mjs'

const filename = 'plan-ai.json'
const base = { id: 'ai-1', instructions: 'Ustal kierunek i sposób wejścia osobno. Oceń wiadomości, fundamenty i reakcję rynku. Zapisz, jaka cena lub luka podważyłaby wejście.' }
const startingCash = 10_000
const fee = 0.001
const slippage = 0.001
const holdingPeriods = [1, 3, 5]
const positive = value => Number.isFinite(value) && value > 0
const sessions = value => Number.isSafeInteger(value) && value > 0
const active = trade => trade.status === 'planned' || trade.status === 'open'
const unfinishedBenchmarks = trade => trade.entry && holdingPeriods.some(period => !trade.timeExits?.[period])
const needsMarket = trade => active(trade) || unfinishedBenchmarks(trade)
const isText = value => typeof value === 'string' && Boolean(value.trim())
const dateLabel = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
const publicLink = value => typeof value === 'string' && /^https:\/\/[^\s/]+/i.test(value)
const direction = side => side === 'long' ? 1 : -1
const inRange = (side, price, stop, target) => (stop === null || direction(side) * (price - stop) > 0) &&
    (target === null || direction(side) * (target - price) > 0)
const beforeOpen = (at, day) => Date.parse(at) < regularOpen(day)
const latestPolicy = book => book.policies.at(-1) ?? base
const dayMs = 86_400_000
const barMs = 5 * 60_000
// NYSE/Nasdaq 2026 Thanksgiving and Christmas schedule. The rest of the feed uses its exchange metadata.
const closedDays = new Set(['2026-11-26', '2026-12-25'])
const scheduledSession = day => isWeekday(day) && !closedDays.has(day)

function planCutoff(now) {
    const day = nyDate.format(now)
    return +now >= regularClose(day) + 60 * 60_000 ? day : sessionCutoff(now)
}

function readPlans(json, path) {
    return existsSync(path(filename)) ? json(path(filename)) : { trades: [], policies: [], proposals: [], decisions: [] }
}

function record(book, trade, event) {
    const row = { ...event, symbol: trade.symbol, tradeId: trade.id, policy: event.policy ?? trade.policy }
    trade.events.push(row)
    book.decisions.push(row)
}

function pnl(trade, price, day) {
    const { shares, basis, dividends } = trade.position
    const borrow = trade.side === 'short' ? trade.budgetUsd * borrowFraction(trade.entry.day, day) : 0
    return direction(trade.side) * shares * (fillPrice(price, trade.side, 'exit', fee) - basis + dividends) - borrow
}

function planView(book, universe) {
    const open = book.trades.filter(trade => trade.status === 'open')
    const planned = book.trades.filter(trade => trade.status === 'planned')
    const closed = book.trades.filter(trade => trade.status === 'closed')
    const realized = closed.reduce((sum, trade) => sum + trade.exit.pnl, 0)
    const unrealized = open.reduce((sum, trade) => sum + pnl(trade, trade.position.mark, trade.through), 0)
    const reserved = [...open, ...planned].reduce((sum, trade) => sum + trade.budgetUsd, 0)
    return {
        universe, equity: startingCash + realized + unrealized, realized, unrealized,
        availableUsd: Math.max(0, Math.min(startingCash + realized, startingCash + realized + unrealized) - reserved),
        policy: latestPolicy(book), costs: { fee, stopSlippage: slippage },
        planned, open, settled: closed.slice(-30).reverse(), decisions: book.decisions.slice(-40).reverse(),
    }
}

// Yahoo expresses historical prices and dividends in the latest split-adjusted share unit.
function splitScale(splitEvents, day) {
    return splitEvents.reduce((scale, split) => split.date > day ? scale * split.factor : scale, 1)
}

function candleInSessionUnits(row, scale) {
    return { date: row.date, open: row.open * scale, high: row.high * scale,
        low: row.low * scale, close: row.close * scale }
}

function rebaseTerms(terms, scale) {
    const price = value => value == null ? value : value / scale
    const entry = terms.entry
    return {
        ...terms,
        ...(terms.stopLoss === undefined ? {} : { stopLoss: price(terms.stopLoss) }),
        ...(terms.takeProfit === undefined ? {} : { takeProfit: price(terms.takeProfit) }),
        ...(entry ? { entry: { ...entry, price: price(entry.price), minPrice: price(entry.minPrice), maxPrice: price(entry.maxPrice) } } : {}),
    }
}

function entryFill(trade, bar) {
    const order = trade.terms.entry
    if (order.type === 'open') {
        return bar.open >= (order.minPrice ?? 0) && bar.open <= (order.maxPrice ?? Infinity) ?
            { price: bar.open, timing: 'otwarcie' } : null
    }
    const falling = (trade.side === 'long') === (order.type === 'limit')
    const reached = price => falling ? price <= order.price : price >= order.price
    if (reached(bar.open)) return { price: bar.open, timing: 'otwarcie' }
    return reached(falling ? bar.low : bar.high) ? { price: order.price, timing: 'w trakcie sesji' } : null
}

function exitFill(trade, bar, enteredIntraday) {
    const { stopLoss, takeProfit, holdSessions } = trade.terms
    const sign = direction(trade.side)
    const throughStop = price => stopLoss !== null && sign * (price - stopLoss) <= 0
    const throughTarget = price => takeProfit !== null && sign * (price - takeProfit) >= 0
    const stop = (price, timing) => ({ price: price * (1 - sign * slippage), timing, reason: 'stop-loss' })
    const target = (price, timing) => ({ price, timing, reason: 'take-profit' })
    if (!enteredIntraday) {
        if (throughStop(bar.open)) return stop(bar.open, 'otwarcie')
        if (throughTarget(bar.open)) return target(bar.open, 'otwarcie')
    }
    if (throughStop(sign > 0 ? bar.low : bar.high)) return stop(stopLoss, 'w trakcie sesji')
    if (!enteredIntraday && throughTarget(sign > 0 ? bar.high : bar.low)) return target(takeProfit, 'w trakcie sesji')
    return holdSessions !== null && trade.position.sessions >= holdSessions ?
        { price: bar.close, timing: 'zamknięcie', reason: 'limit-sesji' } : null
}

function execution(day, fill) {
    return { ...fill, day, ...(fill.timing === 'otwarcie' ? { at: new Date(regularOpen(day)).toISOString() } : {}) }
}

function closeTrade(book, trade, day, fill) {
    trade.exit = { ...execution(day, fill), pnl: pnl(trade, fill.price, day) }
    trade.status = 'closed'
    record(book, trade, { type: 'wyjście', ...trade.exit })
}

function entryCheck(trade, bar, fill) {
    const { side, terms, budgetUsd } = trade
    const borrow = side === 'short' ? borrowFraction(bar.date, bar.date) : 0
    const net = (entry, exit) => directionalReturn(side, entry, exit, fee, 0, borrow)
    function withProtection(entry) {
        if (!entry) return { filled: false, netReturn: 0, outcome: 'warunek wejścia' }
        if (!inRange(side, entry.price, terms.stopLoss, terms.takeProfit)) {
            return { filled: false, netReturn: 0, outcome: 'otwarcie poza stopem lub celem' }
        }
        const dayTrade = { side, terms: { ...terms, holdSessions: 1 }, position: { sessions: 1 } }
        const exit = exitFill(dayTrade, bar, entry.timing !== 'otwarcie')
        return { filled: true, entry: entry.price, exit: exit.price, outcome: exit.reason, netReturn: net(entry.price, exit.price) }
    }
    const directional = net(bar.open, bar.close)
    const openWithProtection = withProtection({ price: bar.open, timing: 'otwarcie' })
    const chosenEntry = withProtection(fill)
    return { day: bar.date, budgetUsd, openToCloseReturn: directional, openWithProtection, chosenEntry }
}

function settleTimeExits(book, data, marketDays) {
    const pending = book.trades.filter(unfinishedBenchmarks)
    const candles = new Map([...new Set(pending.map(trade => trade.symbol))].map(symbol => [
        symbol, new Map((data[symbol]?.bars ?? []).map(row => [row.date, row])),
    ]))
    for (const trade of pending) {
        const first = marketDays.indexOf(trade.entry.day)
        if (first < 0) continue
        const quote = data[trade.symbol]
        const scale = splitScale(quote?.splits ?? [], trade.entry.day)
        for (const period of holdingPeriods) {
            if (trade.timeExits?.[period]) continue
            const day = marketDays[first + period - 1]
            const close = candles.get(trade.symbol).get(day)?.close
            if (!positive(close)) continue
            // Express the closing price and interim distributions in the original entry's share units.
            const dividends = (quote.dividends ?? []).filter(item => item.date > trade.entry.day && item.date <= day)
                .reduce((sum, item) => sum + item.amount * scale, 0)
            const borrow = trade.side === 'short' ? borrowFraction(trade.entry.day, day) : 0
            const result = directionalReturn(trade.side, trade.entry.price, close * scale, fee, dividends, borrow)
            trade.timeExits ??= {}
            trade.timeExits[period] = { day, netReturn: result }
        }
    }
}

function settlePlans(book, data) {
    const next = structuredClone(book)
    const marketDays = (data.SPY?.bars ?? []).map(row => row.date)
    for (const trade of next.trades.filter(active)) {
        delete trade.waitingFor
        const quote = data[trade.symbol]
        const bars = new Map((quote?.bars ?? []).map(row => [row.date, row]))
        const splits = quote?.splits ?? []
        for (const day of marketDays) {
            if (day <= (trade.through ?? '') || !beforeOpen(trade.createdAt, day)) continue
            if (trade.status === 'planned' && trade.terms.entry.notBefore && day < trade.terms.entry.notBefore) continue
            if (!bars.has(day)) {
                trade.waitingFor = day
                break
            }
            trade.through = day
            const split = splits.filter(item => item.date > trade.basisDay && item.date <= day)
                .reduce((scale, item) => scale * item.factor, 1)
            trade.basisDay = day
            if (split !== 1) {
                trade.terms = rebaseTerms(trade.terms, split)
                if (trade.position) {
                    trade.position.shares *= split
                    trade.position.basis /= split
                    trade.position.dividends /= split
                }
                record(next, trade, { type: 'split', day, factor: split })
            }
            const factor = splitScale(splits, day)
            const bar = candleInSessionUnits(bars.get(day), factor)
            if (trade.position) {
                trade.position.dividends += factor * (quote.dividends ?? [])
                    .filter(item => item.date === day).reduce((sum, item) => sum + item.amount, 0)
            }
            let closing = false
            while (trade.changes.length && beforeOpen(trade.changes[0].at, day)) {
                const change = trade.changes.shift()
                closing ||= change.action === 'close'
                if (change.action === 'update') {
                    const part = splits.filter(item => item.date > change.basisDay && item.date <= day)
                        .reduce((scale, item) => scale * item.factor, 1)
                    Object.assign(trade.terms, rebaseTerms(change.terms, part))
                }
                record(next, trade, { type: 'plan obowiązuje', day, change })
            }
            const timeLimit = trade.terms.holdSessions !== null && trade.position?.sessions >= trade.terms.holdSessions
            if (trade.status === 'open' && (closing || timeLimit)) {
                closeTrade(next, trade, day, { price: bar.open, timing: 'otwarcie', reason: closing ? 'decyzja AI' : 'limit-sesji' })
                break
            }
            let enteredIntraday = false
            if (trade.status === 'planned') {
                trade.waited++
                const fill = entryFill(trade, bar)
                if (trade.waited === 1 && !trade.entryCheck) trade.entryCheck = entryCheck(trade, bar, fill)
                if (!fill && trade.waited < trade.terms.entry.waitSessions) continue
                if (!fill || !inRange(trade.side, fill.price, trade.terms.stopLoss, trade.terms.takeProfit)) {
                    trade.status = 'expired'
                    record(next, trade, { type: 'wygaśnięcie', day, reason: fill ? 'Cena wejścia poza stopem lub celem' : 'Brak wykonania w terminie' })
                    break
                }
                trade.entry = execution(day, fill)
                const basis = fillPrice(fill.price, trade.side, 'entry', fee)
                trade.position = { shares: trade.budgetUsd / (trade.side === 'long' ? basis : fill.price),
                    basis, dividends: 0, sessions: 0, mark: fill.price }
                trade.status = 'open'
                enteredIntraday = fill.timing !== 'otwarcie'
                record(next, trade, { type: 'wejście', ...trade.entry })
            }
            trade.position.sessions++
            trade.position.mark = bar.close
            const fill = exitFill(trade, bar, enteredIntraday)
            if (fill) {
                closeTrade(next, trade, day, fill)
                break
            }
        }
    }
    settleTimeExits(next, data, marketDays)
    return next
}

function reasoning(input) {
    if (!isText(input.reason) || !Array.isArray(input.sources) || !input.sources.length ||
        !input.sources.every(publicLink)) throw new Error('Podaj uzasadnienie i co najmniej jedno źródło HTTPS.')
    return { reason: input.reason.trim(), sources: [...new Set(input.sources)] }
}

function validateTerms(side, terms, reference) {
    if ((terms.stopLoss !== null && !positive(terms.stopLoss)) || (terms.takeProfit !== null && !positive(terms.takeProfit)) ||
        (terms.holdSessions !== null && !sessions(terms.holdSessions)) || !positive(reference) ||
        !inRange(side, reference, terms.stopLoss, terms.takeProfit)) {
        throw new Error('Podaj poziom lub null dla stopa oraz dodatnią liczbę sesji lub null. Stop i cel muszą leżeć po właściwych stronach ceny.')
    }
}

function registerPlans(book, inputs, universe, data, now) {
    const next = structuredClone(book)
    const rows = Array.isArray(inputs) ? inputs : [inputs]
    if (!rows.length || rows.length > universe.length || new Set(rows.map(row => row?.symbol)).size !== rows.length) {
        throw new Error('Podaj jedną decyzję na spółkę w danym wywołaniu.')
    }
    const at = now.toISOString()
    const today = nyDate.format(now)
    for (const row of rows) {
        const { symbol, action } = row ?? {}
        if (!universe.includes(symbol)) throw new Error('Instrument spoza koszyka AI: ' + symbol)
        const evidence = { ...reasoning(row), at, action, policy: latestPolicy(next).id }
        const existing = next.trades.find(trade => trade.symbol === symbol && active(trade))
        if (action === 'cash' && !existing) {
            next.decisions.push({ type: 'gotówka', symbol, ...evidence })
            continue
        }
        if (action === 'cancel' && existing?.status === 'planned') {
            const latest = data.SPY?.bars.at(-1)?.date
            if (!latest || existing.waitingFor || (scheduledSession(today) && regularOpen(today) <= +now && latest < today &&
                beforeOpen(existing.createdAt, today) &&
                (!existing.terms.entry.notBefore || today >= existing.terms.entry.notBefore))) {
                throw new Error(symbol + ' · w bieżącej sesji wejście mogło się już wykonać. Rozlicz świece przed anulowaniem.')
            }
            existing.status = 'cancelled'
            record(next, existing, { type: 'anulowanie', ...evidence })
            continue
        }
        const latest = data[symbol]?.bars.at(-1)
        const day = data.SPY?.bars.at(-1)?.date
        if (action === 'close' && existing?.status === 'open') {
            existing.changes.push({ ...evidence, basisDay: today })
            record(next, existing, { type: 'decyzja', ...evidence })
            continue
        }
        if (!latest || latest.date !== day || existing?.waitingFor) throw new Error(symbol + ' · brak wspólnej zamkniętej sesji do oceny.')
        if (action === 'update' && existing?.status === 'open') {
            const terms = Object.fromEntries(['stopLoss', 'takeProfit', 'holdSessions']
                .filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]]))
            if (!Object.keys(terms).length) throw new Error('Zmień stop, cel lub maksymalny czas pozycji.')
            const prior = existing.changes.reduce((result, change) => ({ ...result, ...change.terms }), existing.terms)
            validateTerms(existing.side, { ...prior, ...terms }, latest.close)
            existing.changes.push({ ...evidence, basisDay: today, terms })
            record(next, existing, { type: 'decyzja', ...evidence, terms })
            continue
        }
        if (!sides.includes(action) || existing) throw new Error(symbol + ' · wybierz nowy long/short/cash albo zarządzaj istniejącym planem.')
        const entry = row.entry === undefined ? { type: 'open' } : row.entry
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(symbol + ' · nieprawidłowy plan wejścia.')
        const waitSessions = entry.waitSessions ?? 1
        if (!['open', 'limit', 'stop'].includes(entry.type) || (entry.type !== 'open' && !positive(entry.price)) ||
            !sessions(waitSessions) || (entry.notBefore !== undefined && (!dateLabel(entry.notBefore) || entry.notBefore < today))) {
            throw new Error(symbol + ' · podaj poprawne wejście open/limit/stop, dodatnią liczbę sesji i opcjonalną datę.')
        }
        const range = [entry.minPrice, entry.maxPrice].filter(value => value !== undefined)
        if ((range.length && entry.type !== 'open') || !range.every(positive) ||
            (entry.minPrice ?? 0) > (entry.maxPrice ?? Infinity)) {
            throw new Error(symbol + ' · minPrice i maxPrice to opcjonalne granice ceny dla wejścia na otwarciu.')
        }
        const terms = { entry: { type: entry.type, price: entry.type === 'open' ? undefined : entry.price,
            notBefore: entry.notBefore, waitSessions, minPrice: entry.minPrice, maxPrice: entry.maxPrice },
            stopLoss: row.stopLoss, takeProfit: row.takeProfit ?? null,
            holdSessions: row.holdSessions }
        validateTerms(action, terms, entry.type === 'open' ? latest.close : entry.price)
        if (!positive(row.budgetUsd) || row.budgetUsd > planView(next, universe).availableUsd + 0.000001) {
            throw new Error(symbol + ' · kwota przekracza wolne środki portfela papierowego.')
        }
        const trade = { id: randomUUID(), symbol, side: action, budgetUsd: row.budgetUsd, terms,
            policy: evidence.policy, createdAt: at, basisDay: today, status: 'planned', waited: 0, changes: [], events: [] }
        next.trades.push(trade)
        record(next, trade, { type: 'decyzja', ...evidence, terms: structuredClone(terms), budgetUsd: trade.budgetUsd })
    }
    return next
}

function feedback(book) {
    return [base, ...book.policies].map(policy => {
        const trades = book.trades.filter(row => row.policy === policy.id && row.status === 'closed')
        const sum = trades.reduce((total, row) => total + row.exit.pnl, 0)
        return { policy, count: trades.length, pnl: sum, wins: trades.filter(row => row.exit.pnl > 0).length,
            byExit: Object.fromEntries([...new Set(trades.map(row => row.exit.reason))].map(reason => {
                const matched = trades.filter(row => row.exit.reason === reason)
                return [reason, { count: matched.length, pnl: matched.reduce((total, row) => total + row.exit.pnl, 0) }]
            })),
            details: trades.slice(-30).map(row => ({ id: row.id, symbol: row.symbol, side: row.side, entry: row.entry, exit: row.exit,
                sessions: row.position.sessions, budgetUsd: row.budgetUsd, decisions: row.events.filter(item => item.type === 'decyzja') })) }
    })
}

function timeExitFeedback(book) {
    const average = values => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null
    const median = values => {
        if (!values.length) return null
        const ordered = [...values].sort((a, b) => a - b)
        return (ordered[Math.floor((ordered.length - 1) / 2)] + ordered[Math.floor(ordered.length / 2)]) / 2
    }
    const summary = trades => {
        const eligible = trades.filter(trade => trade.entry)
        const matched = eligible.filter(trade => !unfinishedBenchmarks(trade))
        return {
            matched: matched.length,
            awaiting: eligible.length - matched.length,
            entrySessions: new Set(matched.map(trade => trade.entry.day)).size,
            periods: Object.fromEntries(holdingPeriods.map(period => {
                const values = matched.map(trade => trade.timeExits[period].netReturn)
                return [period, { averageNetReturn: average(values), medianNetReturn: median(values),
                    winRate: average(values.map(result => Number(result > 0))) }]
            })),
            pairedDifferences: Object.fromEntries(holdingPeriods.slice(1).map(period => [
                '1_vs_' + period, average(matched.map(trade => trade.timeExits[1].netReturn - trade.timeExits[period].netReturn)),
            ])),
        }
    }
    return {
        method: 'Te same wykonane wejścia. Wyjście na zamknięciu sesji 1, 3 lub 5. Porównanie po kosztach, z dywidendami i kosztem shorta, bez stopa i celu.',
        all: summary(book.trades),
        bySide: Object.fromEntries(sides.map(side => [side, summary(book.trades.filter(trade => trade.side === side))])),
    }
}

function entryFeedback(book) {
    const details = book.trades.filter(trade => trade.entryCheck).map(trade => ({
        id: trade.id, symbol: trade.symbol, side: trade.side, policy: trade.policy,
        type: trade.terms.entry.type, ...trade.entryCheck,
    })).sort((a, b) => a.day.localeCompare(b.day))
    function summarize(rows) {
        return {
            reviewed: rows.length, sessions: new Set(rows.map(row => row.day)).size,
            directionHits: rows.filter(row => row.openToCloseReturn > 0).length,
            chosenFills: rows.filter(row => row.chosenEntry.filled).length,
            openFills: rows.filter(row => row.openWithProtection.filled).length,
            missedProfitableOpens: rows.filter(row => !row.chosenEntry.filled && row.openWithProtection.netReturn > 0).length,
            avoidedLosingOpens: rows.filter(row => !row.chosenEntry.filled && row.openWithProtection.netReturn < 0).length,
            chosenPnl: rows.reduce((sum, row) => sum + row.budgetUsd * row.chosenEntry.netReturn, 0),
            openPnl: rows.reduce((sum, row) => sum + row.budgetUsd * row.openWithProtection.netReturn, 0),
        }
    }
    return {
        method: 'Pierwsza kwalifikująca się sesja każdego planu. Kierunek od otwarcia do zamknięcia po kosztach. Osobno wybrane wejście i wejście na otwarciu z tymi samymi stopem i celem, rozliczone do końca dnia. Brak wejścia ma wynik 0. To porównanie okazji, bez przepływów kapitału portfela.',
        all: summarize(details),
        byEntryType: Object.fromEntries(['open', 'limit', 'stop'].map(type => [type, summarize(details.filter(row => row.type === type))])),
        details: details.slice(-40).reverse(),
    }
}

function registerPolicy(book, input, now) {
    const { hypothesis, instructions, criterion, basedOn } = input ?? {}
    const evaluated = new Set(book.trades.filter(row => row.status === 'closed' || row.entryCheck).map(row => row.id))
    if (![hypothesis, instructions, criterion].every(isText) || !Array.isArray(basedOn) ||
        !basedOn.length || !basedOn.every(id => evaluated.has(id))) {
        throw new Error('Podaj hipotezę, nową instrukcję, kryterium i ID rozliczonych pozycji lub porównań wejścia (basedOn).')
    }
    // Propozycja nie zmienia bieżącej instrukcji (latestPolicy czyta wyłącznie book.policies). Zmiana wchodzi przez arenę
    // (papier arena nowy ...) albo przez zaliczony eksperyment z intraday-experiments.mjs.
    const proposal = { id: 'propozycja-' + ((book.proposals?.length ?? 0) + 1), status: 'propozycja', at: now.toISOString(),
        basedOn: [...new Set(basedOn)], hypothesis: hypothesis.trim(), instructions: instructions.trim(), criterion: criterion.trim(),
        parent: latestPolicy(book).id }
    return { ...book, proposals: [...(book.proposals ?? []), proposal] }
}

const planUniverse = observed => observed.filter(symbol => (companies[symbol]?.currency ?? 'USD') === 'USD')

function planWindows(book, now) {
    const activeTrades = book.trades.filter(needsMarket)
    if (!activeTrades.length) return {}
    const start = Math.min(...activeTrades.map(row => Date.parse(row.createdAt)))
    if (+now - start < 600 * dayMs) return {}
    const from = new Date(start - 160 * dayMs).toISOString().slice(0, 10)
    return Object.fromEntries(['SPY', ...activeTrades.map(row => row.symbol)].map(symbol => [symbol, from]))
}

function checkIntraday(trade, result, now) {
    const day = nyDate.format(now)
    const request = result?.meta
    const period = request?.currentTradingPeriod?.regular
    const starts = period?.start * 1000
    const ends = period?.end * 1000
    if (request?.symbol !== trade.symbol || request?.currency !== 'USD' ||
        starts !== regularOpen(day) || !Number.isFinite(ends) || ends <= starts ||
        (regularClose(day) < starts + 390 * 60_000 && ends !== regularClose(day))) {
        return { symbol: trade.symbol, status: 'niepotwierdzona sesja' }
    }
    const prices = result.indicators?.quote?.[0] ?? {}
    const bars = (result.timestamp ?? []).flatMap((stamp, i) => {
        const ms = stamp * 1000
        const row = { at: ms, open: prices.open?.[i], low: prices.low?.[i], high: prices.high?.[i] }
        return ms >= starts && ms + barMs <= Math.min(+now, ends) && [row.open, row.low, row.high].every(positive) ? [row] : []
    })
    const split = Object.values(result.events?.splits ?? {}).filter(event => event.date * 1000 <= +now &&
        nyDate.format(new Date(event.date * 1000)) > trade.basisDay)
        .reduce((factor, event) => factor * event.numerator / event.denominator, 1)
    if (!positive(split)) return { symbol: trade.symbol, status: 'niepotwierdzony split' }
    const terms = split === 1 ? trade.terms : rebaseTerms(trade.terms, split)
    const candidate = terms.entry.type === 'open' ? bars.filter(bar => bar.at === starts) : bars
    const hit = candidate.find(bar => entryFill({ side: trade.side, terms }, bar))
    const continuous = bars.length > 0 && bars.every((bar, i) => bar.at === starts + i * barMs)
    const status = hit ? 'warunek ceny widoczny' : !candidate.length ? 'brak zamkniętej świecy do sprawdzenia' :
        continuous ? 'warunku ceny nie widać' : 'brak potwierdzenia w niepełnych danych'
    return { symbol: trade.symbol, status, order: terms.entry,
        until: bars.length ? new Date(bars.at(-1).at + barMs).toISOString() : null,
        firstTouchBar: hit ? new Date(hit.at).toISOString() : null, candles: bars.length, continuous,
        model: 'Odczyt świec 5-minutowych. Status dotyczy warunku ceny. Księgowanie odbywa się po zamknięciu sesji.' }
}

async function checkOrders(book, now, download) {
    const day = nyDate.format(now)
    const pending = book.trades.filter(trade => trade.status === 'planned')
    const items = []
    for (let i = 0; i < pending.length; i += 5) {
        items.push(...await Promise.all(pending.slice(i, i + 5).map(async trade => {
            if (!scheduledSession(day) || +now < regularOpen(day)) {
                return { symbol: trade.symbol, status: 'poza bieżącą sesją' }
            }
            if (!beforeOpen(trade.createdAt, day) || (trade.terms.entry.notBefore ?? '') > day || (trade.through ?? '') >= day) {
                return { symbol: trade.symbol, status: 'plan na późniejszą sesję' }
            }
            const url = 'https://query1.finance.yahoo.com/v8/finance/chart/' + encodeURIComponent(trade.symbol) +
                '?range=5d&interval=5m&includePrePost=false&events=div%2Csplits'
            try {
                return { ...checkIntraday(trade, JSON.parse(await download(url)).chart.result?.[0], now), source: url }
            } catch {
                return { symbol: trade.symbol, status: 'brak odczytu Yahoo', source: url }
            }
        })))
    }
    return { at: now.toISOString(), items }
}

async function planCommand([command = 'stan', file, ...rest]) {
    const { json, path, marketData, locked, save, observedStocks, download } = await import('./papier.mjs')
    const universe = planUniverse(observedStocks)
    const input = ['zapisz', 'polityka'].includes(command)
    if (rest.length || input !== Boolean(file) || !['stan', 'feedback', 'horyzonty', 'wejscia', 'sprawdz', 'zapisz', 'rozlicz', 'polityka'].includes(command)) {
        throw new Error('Składnia: papier plan-ai stan | feedback | horyzonty | wejscia | sprawdz | rozlicz | zapisz <plik lub -> | polityka <plik lub ->')
    }
    if (command === 'sprawdz') {
        console.log(JSON.stringify(await checkOrders(readPlans(json, path), new Date(), download), null, 2))
        return
    }
    if (['stan', 'feedback', 'horyzonty', 'wejscia'].includes(command)) {
        const book = readPlans(json, path)
        const result = command === 'stan' ? planView(book, universe) :
            command === 'feedback' ? feedback(book) : command === 'horyzonty' ? timeExitFeedback(book) : entryFeedback(book)
        console.log(JSON.stringify(result, null, 2))
        return
    }
    const payload = input ? json(file === '-' ? 0 : file) : null
    await locked(async () => {
        let book = readPlans(json, path)
        if (command === 'polityka') book = registerPolicy(book, payload, new Date())
        else {
            const activeRows = book.trades.filter(needsMarket)
            const symbols = new Set(['SPY', ...activeRows.map(row => row.symbol)])
            for (const item of input ? (Array.isArray(payload) ? payload : [payload]) : []) {
                if (universe.includes(item?.symbol)) symbols.add(item.symbol)
            }
            const now = new Date()
            const { data } = await marketData([...symbols], now, false, { windows: planWindows(book, now), cutoff: planCutoff(now) })
            if (!data.SPY) throw new Error('Brak kalendarza zamkniętych sesji SPY.')
            book = settlePlans(book, data)
            if (command === 'zapisz') book = registerPlans(book, payload, universe, data, new Date())
        }
        save(filename, JSON.stringify(book, null, 2) + '\n')
        if (command === 'polityka') {
            console.log('Zapisano propozycję ' + book.proposals.at(-1).id + ' (status: propozycja). Bieżąca instrukcja nie została zmieniona.')
            console.log('Zmianę uruchom jako pretendenta: papier arena nowy ID "hipoteza" "co zmieniam" (wersja zmieni się dopiero po awansie w arenie).')
            return
        }
        console.log(JSON.stringify(planView(book, universe), null, 2))
    })
}

export { planCommand, planUniverse, readPlans, planView, settlePlans, registerPlans, registerPolicy, feedback, timeExitFeedback,
    entryFeedback, planWindows, planCutoff, checkOrders, filename }
