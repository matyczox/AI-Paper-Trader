import { isDeepStrictEqual } from 'node:util'
import { regularOpen } from './sesje.mjs'

const protocol = {version:2, sampleSize:30, maxMissing:3, minDeltaBps:10, maxDrawdownIncreaseBps:50, maxP:0.01,
    drawdownBasis:'orderBudgetUsd'}
const maxTesting = 5
const bar = 300_000
const clock = ms => new Date(ms).toISOString()
const round = value => Number(value.toFixed(2))
const opening = action => ['long','short'].includes(action.action)
const active = order => ['pending','open'].includes(order.status)
const entries = ['open','market','limit','stop']
const hasPrice = entry => ['limit','stop'].includes(entry?.type)
const plain = value => value && typeof value === 'object' && !Array.isArray(value)
const finite = (value,min,max) => Number.isFinite(value) && value >= min && value <= max
const integer = (value,min,max) => Number.isInteger(value) && finite(value,min,max)
const bounded = action => integer(action.holdSessions,1,5) || typeof action.exitAt === 'string'
const version = book => (book.policies?.length ?? 0) + 1

function normalize(rule, codes) {
    if (!plain(rule) || Object.keys(rule).some(key=>!['scope','patch'].includes(key))) return null
    const {scope = {}, patch} = rule
    const scopeChecks = {
        symbol:x=>Object.hasOwn(codes,x), side:x=>['long','short'].includes(x),
        entryType:x=>entries.includes(x), minVix:x=>finite(x,0,150), maxVix:x=>finite(x,0,150)
    }
    const patchChecks = {
        entryType:x=>entries.includes(x),
        entryOffsetPct:x=>finite(x,-15,15),
        stopMultiplier:x=>finite(x,0.5,2),
        targetMultiplier:x=>finite(x,0.5,2),
        holdSessions:x=>integer(x,1,5),
        waitSessions:x=>integer(x,1,5)
    }
    const checked = (fields, checks) => plain(fields) && Object.entries(fields)
        .every(([key,value])=>Object.hasOwn(checks,key) && checks[key](value))
    if (!checked(scope,scopeChecks) || !checked(patch,patchChecks) || !Object.keys(patch).length) return null
    if ((scope.minVix??0)>(scope.maxVix??150)) return null
    if (patch.entryOffsetPct!==undefined && patch.entryType && !hasPrice({type:patch.entryType})) return null
    return structuredClone({scope,patch})
}

export function registerTrial(book, engine, id, rule, day, at) {
    if (rule == null) return null
    const spec = normalize(rule,engine.codes)
    if (!spec) return {status:'invalid', reason:'Niedozwolony warunek lub zmiana parametrów zlecenia.'}
    const trials = book.experiments ?? []
    if (trials.some(trial=>trial.baseVersion===version(book) && isDeepStrictEqual(trial.spec,spec)) ||
        book.policies?.some(policy=>isDeepStrictEqual(policy.spec,spec))) return {status:'duplicate'}
    if (trials.filter(trial=>trial.status==='testing').length >= maxTesting) return {status:'full'}
    book.experiments ??= []
    book.experiments.push({id,spec,baseVersion:version(book),status:'testing',registeredDay:day,at,protocol:{...protocol},
        pairs:[], pending:null, discarded:[]})
    return {status:'testing', id}
}

function matches(scope, raw, input) {
    const vx = input.market?.['^VIX']
    const vix = vx?.current?.last ?? vx?.prev
    return opening(raw) &&
        (!scope.symbol || raw.id === scope.symbol) &&
        (!scope.side || raw.action === scope.side) &&
        (!scope.entryType || raw.entry?.type === scope.entryType) &&
        (scope.minVix===undefined && scope.maxVix===undefined ||
            Number.isFinite(vix) && vix>=(scope.minVix??0) && vix<=(scope.maxVix??Infinity))
}

function changeOrder(action, patch, input) {
    if (!bounded(action)) return action
    const quote = input.stocks?.find(stock=>stock.id===action.id)
    const mark = quote?.now?.last ?? quote?.prior?.[0]
    const oldReference = action.entry.price ?? mark
    const next = structuredClone(action)
    const type = patch.entryType ?? action.entry.type
    if (hasPrice({type}) && (type!==action.entry.type || patch.entryOffsetPct!==undefined)) {
        const reference = action.entry.price ?? mark
        if (!Number.isFinite(reference)) return action
        next.entry = {type, price:round(reference*(1+(patch.entryOffsetPct??0)/100))}
    } else if (!hasPrice({type})) {
        if (patch.entryOffsetPct!==undefined) return action
        if (type!==action.entry.type) next.entry = {type}
    }
    const newReference = next.entry.price ?? mark
    for (const [field,multiplier] of [['stopLoss',patch.stopMultiplier],['takeProfit',patch.targetMultiplier]]) {
        if (multiplier!==undefined && Number.isFinite(action[field]) && Number.isFinite(oldReference) && Number.isFinite(newReference))
            next[field] = round(newReference+(action[field]-oldReference)*multiplier)
    }
    if (patch.holdSessions!==undefined) next.holdSessions = patch.holdSessions
    if (patch.waitSessions!==undefined) {
        delete next.expiresAt
        next.waitSessions = patch.waitSessions
    }
    return next
}

export function prepareOrders(book, engine, state, raw, input, day, validation) {
    const decision = structuredClone(raw)
    const applied = []
    for (const policy of book.policies??[]) {
        for (const [index,action] of raw.actions.entries()) {
            if (!matches(policy.spec.scope,action,input)) continue
            const original = decision.actions[index]
            const changed = changeOrder(original,policy.spec.patch,input)
            if (isDeepStrictEqual(original,changed)) continue
            decision.actions[index] = changed
            try {
                engine.apply(state,decision,validation)
                applied.push({id:policy.id, symbol:action.id})
            } catch {
                decision.actions[index] = original
            }
        }
    }
    const candidates = []
    for (const trial of book.experiments??[]) {
        if (!canEnroll(book,trial,day)) continue
        const ordered = [...raw.actions.keys()].sort((a,b)=>raw.actions[a].id.localeCompare(raw.actions[b].id))
        for (const index of ordered) {
            const base = decision.actions[index]
            if (!matches(trial.spec.scope,raw.actions[index],input)) continue
            const variant = changeOrder(base,trial.spec.patch,input)
            if (isDeepStrictEqual(base,variant)) continue
            const withVariant = {...decision, actions:decision.actions.with(index,variant)}
            try {engine.apply(state,withVariant,validation)} catch {continue}
            candidates.push({id:trial.id, base, variant})
            break
        }
    }
    return {decision, applied, candidates, policyVersion:version(book)}
}

function canEnroll(book, trial, day) {
    return trial.status==='testing' && !trial.pending &&
        trial.baseVersion===version(book) && day>trial.registeredDay &&
        day>(trial.lastResolvedDay??'') && day>(trial.lastStartedDay??'')
}

function singleOrder(engine, state, action) {
    const seed = {...engine.newState(),dayIndex:state.dayIndex,cursor:state.cursor,seen:state.seen}
    return engine.apply(seed,{mode:'trade',next:'next',notes:'Papierowa próba hipotezy',actions:[action]})
}

function startCurrentEvidence(trial) {
    if (trial.protocol.version === protocol.version) return
    if (trial.pairs.length || trial.pending || trial.discarded.length) {
        trial.legacyEvidence = {protocol:trial.protocol,pairs:trial.pairs,pending:trial.pending,discarded:trial.discarded}
    }
    trial.pairs = []
    trial.pending = null
    trial.discarded = []
    trial.protocol = {...trial.protocol,version:protocol.version,drawdownBasis:protocol.drawdownBasis}
}

export function enrollTrials(book, engine, state, candidates, decisionNumber) {
    const day = engine.currentDay(state)
    for (const plan of candidates) {
        const trial = book.experiments?.find(row=>row.id===plan.id)
        if (!trial || !canEnroll(book,trial,day)) continue
        startCurrentEvidence(trial)
        try {
            const base = singleOrder(engine,state,plan.base)
            const variant = singleOrder(engine,state,plan.variant)
            trial.pending = {symbol:plan.base.id, day, at:clock(state.cursor), decisionNumber,
                budget:plan.base.budgetUsd, legs:[base,variant], paths:[[0],[0]]}
            trial.lastStartedDay = day
        } catch {
            // A stale experimental plan has no effect on the actual order.
        }
    }
}

function net(leg, path) {
    const order = leg.orders[0]
    return {pnlUsd:order.exit?.pnl??0,status:order.status,reason:order.exit?.reason??order.expiry?.reason,
        entry:order.entry?{price:order.entry.price,bar:order.entry.bar}:null,exit:order.exit??null,expiry:order.expiry??null,
        path}
}

function drawdown(values) {
    let equity=0, peak=0, worst=0
    for (const value of values) {
        equity+=value
        peak=Math.max(peak,equity)
        worst=Math.max(worst,peak-equity)
    }
    return worst
}

function completePath(leg) {
    const path = leg.path
    return Array.isArray(path) && path.length >= 2 && path[0] === 0 && path.at(-1) === leg.pnlUsd &&
        path.every(Number.isFinite)
}

function markedDrawdowns(pairs, side) {
    let accumulated = 0, peak = 0, combined = 0, individual = 0
    for (const pair of pairs) {
        let pairPeak = 0
        // Każdą nogę przeliczamy na pb jej budżetu zlecenia. Zrealizowane wyniki przesuwają początek kolejnej pary.
        for (const mark of pair[side].path) {
            const points = mark / pair.budget * 10_000
            pairPeak = Math.max(pairPeak,points)
            individual = Math.max(individual,pairPeak-points)
            peak = Math.max(peak,accumulated+points)
            combined = Math.max(combined,peak-(accumulated+points))
        }
        accumulated += pair[side].pnlUsd / pair.budget * 10_000
    }
    return {combined,individual}
}

function signProbability(wins, losses) {
    const total=wins+losses
    let term=2**(-total), p=0
    for (let i=0;i<=total;i++) {
        if(i>=wins) p+=term
        term*=((total-i)/(i+1))
    }
    return p
}

function evaluate(pairs, discarded, criteria) {
    const base=pairs.map(pair=>pair.base.pnlUsd/pair.budget*10000)
    const variant=pairs.map(pair=>pair.variant.pnlUsd/pair.budget*10000)
    const delta=variant.map((value,i)=>value-base[i])
    const sum=values=>values.reduce((n,value)=>n+value,0)
    const wins=delta.filter(value=>value>1e-6).length
    const losses=delta.filter(value=>value< -1e-6).length
    const mean=sum(delta)/pairs.length
    const meanVariant=sum(variant)/pairs.length
    const p=signProbability(wins,losses)
    const baseRealized=drawdown(base)
    const variantRealized=drawdown(variant)
    const pathComplete=pairs.every(pair=>Number.isFinite(pair.budget) && pair.budget>0 &&
        completePath(pair.base) && completePath(pair.variant) && pair.base.path.length===pair.variant.path.length)
    const baseMarked=pathComplete ? markedDrawdowns(pairs,'base') : null
    const variantMarked=pathComplete ? markedDrawdowns(pairs,'variant') : null
    const basePnl=sum(pairs.map(pair=>pair.base.pnlUsd))
    const variantPnl=sum(pairs.map(pair=>pair.variant.pnlUsd))
    const withinLimit=(base,variant)=>variant<=base+criteria.maxDrawdownIncreaseBps
    const passed=pathComplete && discarded<=criteria.maxMissing && mean>=criteria.minDeltaBps && meanVariant>0 &&
        variantPnl>Math.max(0,basePnl) && sum(delta)-Math.max(...delta)>0 &&
        p<=criteria.maxP && withinLimit(baseRealized,variantRealized) &&
        withinLimit(baseMarked.individual,variantMarked.individual) && withinLimit(baseMarked.combined,variantMarked.combined)
    return {passed,wins,losses,p,baseMeanBps:round(sum(base)/pairs.length),variantMeanBps:round(meanVariant),
        deltaBps:round(mean),pathComplete,drawdownBasis:criteria.drawdownBasis,
        baseDrawdownBps:baseMarked ? round(baseMarked.combined) : null,
        variantDrawdownBps:variantMarked ? round(variantMarked.combined) : null,
        basePairDrawdownBps:baseMarked ? round(baseMarked.individual) : null,
        variantPairDrawdownBps:variantMarked ? round(variantMarked.individual) : null,
        baseRealizedDrawdownBps:round(baseRealized),variantRealizedDrawdownBps:round(variantRealized),
        basePnlUsd:round(basePnl),variantPnlUsd:round(variantPnl)}
}

function resolveTrial(book, trial, at) {
    trial.result = evaluate(trial.pairs,trial.discarded.length,trial.protocol)
    trial.completedAt = clock(at)
    trial.status = trial.result.passed ? 'promoted' : 'rejected'
    if (!trial.result.passed) return
    book.policies ??= []
    book.policies.push({id:trial.id,spec:trial.spec,version:version(book)+1,promotedAt:trial.completedAt})
    for (const other of book.experiments) {
        if (other.status!=='testing') continue
        other.status = 'superseded'
        other.completedAt = trial.completedAt
        other.supersededBy = trial.id
        other.pending = null
    }
}

function advancePair(trial, engine, source, now, today, rebase) {
    const pair=trial.pending
    const {legs,symbol,paths}=pair
    for (;;) {
        const lead=legs.find(leg=>active(leg.orders[0]))
        const day=engine.currentDay(lead)
        const index=lead.seen
        const end=regularOpen(day)+(index+1)*bar
        if (index===engine.barCount(day)) {
            if (day>=today || lead.dayIndex+1>=engine.days.length) return
            const next=lead.dayIndex+1
            for (const leg of legs.filter(leg=>active(leg.orders[0]))) {
                leg.dayIndex=next
                leg.seen=0
                leg.cursor=engine.firstReview(engine.days[next])
            }
            continue
        }
        if (end>now) return
        if (!engine.bars[symbol]?.[day]?.[index]) {
            if (day<today) {
                trial.discarded.push({day:pair.day, gapAt:clock(end), symbol})
                trial.lastResolvedDay=today
                trial.pending=null
            }
            return
        }
        for (const [i,leg] of legs.entries()) {
            if (active(leg.orders[0])) {
                if (index===0) rebase(engine,leg,day,source)
                engine.processBar(leg,index)
            }
            const {realized,markToMarket}=engine.account(leg)
            paths[i].push(realized+markToMarket)
        }
        if (legs.some(leg=>active(leg.orders[0]))) continue
        const {legs:_,paths:__,...sample}=pair
        trial.pairs.push({...sample,resolvedAt:clock(end), base:net(legs[0],paths[0]), variant:net(legs[1],paths[1])})
        trial.lastResolvedDay=day
        trial.pending=null
        return
    }
}

export function settleTrials(book, engine, source, now, today, rebase) {
    for (const trial of book.experiments??[]) {
        if (trial.status!=='testing') continue
        startCurrentEvidence(trial)
        if (!trial.pending) continue
        advancePair(trial,engine,source,now,today,rebase)
        if (trial.pairs.length===trial.protocol.sampleSize) resolveTrial(book,trial,now)
    }
}

export function experimentsOf(book) {
    const trials=book.experiments??[]
    const brief=trial=>({id:trial.id,status:trial.status,scope:trial.spec.scope,patch:trial.spec.patch,
        change:book.hypotheses?.find(row=>row.id===trial.id)?.change,baseVersion:trial.baseVersion,pairs:trial.pairs.length,sampleSize:trial.protocol.sampleSize,missing:trial.discarded.length,
        protocolVersion:trial.protocol.version??1,legacyPairs:trial.legacyEvidence?.pairs.length??0,
        pending:trial.pending?.symbol??null,result:trial.result,supersededBy:trial.supersededBy})
    return {version:version(book), sampleSize:protocol.sampleSize, policies:book.policies??[],
        trials:[...trials.filter(row=>row.status==='testing'),...trials.filter(row=>row.status!=='testing').slice(-6)].map(brief)}
}
