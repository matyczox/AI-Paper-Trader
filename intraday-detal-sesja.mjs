import { join } from 'node:path'
import { openRetailJournal } from './intraday-detal.mjs'
import { fetchRetailSources } from './intraday-detal-zrodla.mjs'
import { fetchPositioningSources } from './intraday-detal-rynek.mjs'
import { openRetailTrial } from './intraday-detal-proba.mjs'
import { nyDate, regularOpen } from './sesje.mjs'

const minute = 60_000

export function retailPaths(root) {
    const folder = join(root, 'portfel-5m', 'detal')
    return { observations: join(folder, 'obserwacje'), trial: join(folder, 'proba') }
}

function neutralMarket(data, previousDay, cutoff, history) {
    const daily = Object.fromEntries(['MU', 'SMH', 'SPY'].map(symbol => [symbol,
        (history[symbol]?.bars ?? []).filter(bar => bar.date <= previousDay).slice(-20)
            .map(({date, open, high, low, close, volume}) => ({date, open, high, low, close, volume}))]))
    const news = (data.events ?? []).filter(item =>
        Date.parse(item.at) <= cutoff && Date.parse(item.accessibleAt) <= cutoff &&
        item.ids?.some(id => id === 'MU' || id === 'SMH') && item.kind !== 'obserwacja X')
        .slice(-8).map(({id, at, accessibleAt, text, url}) => ({id, at, accessibleAt, text, url}))
    return { daily, news }
}

export function createRetailSession({root, mode = 'kontrola', isOwner, studyActive, openDay, closeSession,
    previousSession, loadSources = fetchRetailSources, loadPositioning = fetchPositioningSources,
    clock = Date.now, invoke, onError = console.error}) {
    const paths = retailPaths(root)
    const journal = openRetailJournal(paths.observations, {isSession: openDay, closeSession})
    const trial = openRetailTrial(paths.trial, {clock, invoke})
    let nextRefresh = 0
    let positioningDay = null
    let nextPositioning = 0
    let refreshing = null
    let forecasting = null
    let lastRecordedDay = null
    let marketBeforeCutoff = null

    async function refresh({force = false} = {}) {
        if (!isOwner()) return null
        if (refreshing) return refreshing
        if (!force && clock() < nextRefresh) return null
        nextRefresh = clock() + 10 * minute
        refreshing = (async () => {
            const date = nyDate.format(new Date(clock()))
            const tasks = [loadSources().then(results => {
                if (isOwner()) journal.recordSources(results, clock())
                if (results.some(s => s.source === 'fidelity' && s.status === 'ok')) nextRefresh = clock() + 30 * minute
                return results
            })]
            if (force || (positioningDay !== date && clock() >= nextPositioning)) {
                nextPositioning = clock() + 60 * minute
                tasks.push(loadPositioning().then(results => {
                    if (isOwner()) journal.recordSources(results, clock())
                    if (results.length && results.every(s => s.status === 'ok')) positioningDay = date
                    return results
                }))
            }
            const groups = await Promise.allSettled(tasks)
            for (const group of groups) if (group.status === 'rejected') onError('Odczyt pozycjonowania · ' + group.reason.message)
            if (groups.every(group => group.status === 'rejected')) throw new Error('Nie udało się zapisać źródeł detalu.')
            return groups.flatMap(group => group.status === 'fulfilled' ? group.value : [])
        })().finally(() => { refreshing = null })
        return refreshing
    }

    function recordSocial(result) {
        if (isOwner()) journal.recordSocial(result, clock())
    }

    function tick({day, data, now = clock()}) {
        if (!isOwner()) return
        const openMs = regularOpen(day)
        // The pre-market questions use one common cutoff, including when a runner restarts late.
        const cutoff = openMs - 15 * minute
        const checked = Date.parse(data.health?.history?.checkedAt)
        if (Number.isFinite(checked) && checked <= cutoff && data.history?.MU?.bars?.length && data.history?.SMH?.bars?.length) {
            marketBeforeCutoff = {day, history: data.history}
        }
        for (const pendingDay of trial.pendingDays()) {
            if (now >= regularOpen(pendingDay) + 60 * minute) {
                trial.settle({day: pendingDay, now, source: data.source})
            }
        }
        if (now < cutoff || forecasting || lastRecordedDay === day || !studyActive(day)) return
        const previousDay = previousSession(day)
        let request = {day, now, openMs, closeMs: closeSession(day)}
        if (now < openMs) {
            const history = marketBeforeCutoff?.day === day ? marketBeforeCutoff.history : {}
            const reactions = journal.contextAt(cutoff, ['MU'], 'reakcje')
            const {hypotheses, mode: _mode, ...measurements} = reactions
            request = {...request, now: cutoff, previousDay, baselineDay: previousSession(previousDay),
                previousCloseMs: closeSession(previousDay), freezeMissing: true,
                observation: journal.observationAt(cutoff, 'MU', {sessionDate: previousDay}),
                history: {MU: history.MU?.bars, SMH: history.SMH?.bars},
                splits: {MU: history.MU?.splits, SMH: history.SMH?.splits},
                packets: {base: neutralMarket(data, previousDay, cutoff, history),
                    retail: measurements, simulation: hypotheses}}
        }
        // Forecast latency must never hold up paper orders or the next five-minute bar.
        forecasting = trial.review(request).then(result => {
            if (['eligible', 'not-eligible', 'unknown', 'skipped-preopen'].includes(result.status)) lastRecordedDay = day
        }).catch(error => onError('Próba prognoz MU · ' + error.message))
            .finally(() => { forecasting = null })
    }

    function dashboard() {
        if (!isOwner()) return {}
        return {retailTrial: trial.summary(), retailObservation: journal.observationAt(clock(), 'MU')}
    }

    return {refresh, recordSocial, tick, dashboard, journal,
        packet: (cutoff, symbols) => journal.contextAt(cutoff, symbols, mode),
        async finish() { await Promise.allSettled([refreshing, forecasting].filter(Boolean)) }}
}
