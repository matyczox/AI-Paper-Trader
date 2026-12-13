import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { createIntradayEngine } from './intraday-engine.mjs'
import { createLiveFeed, traded } from './intraday-feed.mjs'
import { openConsensusJournal } from './intraday-konsensus.mjs'
import { valuationPacket, valuationSymbols } from './intraday-pakiet-wycen.mjs'
import { compactPrediction, sessionSources } from './intraday-zrodla.mjs'
import { createRetailSession } from './intraday-detal-sesja.mjs'
import { retailMode } from './intraday-detal-profil.mjs'
import { startRetailAssessment } from './intraday-detal-ocena.mjs'
import { modelDecision } from './intraday-modele.mjs'
import { feedbackOf, recordLesson } from './intraday-feedback.mjs'
import { registerPassed, settlePassed } from './intraday-kandydaci.mjs'
import { enrollTrials, experimentsOf, prepareOrders, registerTrial, settleTrials } from './intraday-experiments.mjs'
import { decisionContext } from './odczyt.mjs'
import { openNewsJournal, seedArchivedNews } from './intraday-news.mjs'
import { isWeekday, nextDay, nyDate, regularOpen } from './sesje.mjs'
import { locked, marketData, renderPanel } from './papier.mjs'
import { loadState as arenaState, mainFolderOf, startActiveRunners } from './arena.mjs'

const directory=dirname(fileURLToPath(import.meta.url))
const storePath=join(directory,'portfel-5m.json')
const lockPath=join(directory,'.portfel-5m.lock')
const runtime=join(directory,'portfel-5m')
const solPauseFile=join(isArenaVariantFolder(directory)?resolve(directory,'../..'):directory,'sol-wstrzymany.json')
function isArenaVariantFolder(folder) { return existsSync(join(folder,'wariant.json')) }
const pausedSol=()=>existsSync(solPauseFile)
const read=file=>JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''))
// Pretendent areny (folder z wariant.json) czyta dane współdzielone (analiza.json, archiwum wiadomości) tylko do odczytu
// z folderu wskazanego w wariant.json (sharedData, względem folderu wariantu) lub w ARENA_SHARED_DATA. Zapisuje wyłącznie u siebie.
const manifest=existsSync(join(directory,'wariant.json'))?read(join(directory,'wariant.json')):null
export const isVariant=Boolean(manifest)
const arenaRoot=manifest?.arena?resolve(directory,'../..'):directory
let activeRetailSession=null
export const dataDirectory=process.env.ARENA_SHARED_DATA?resolve(process.env.ARENA_SHARED_DATA):manifest?.sharedData?resolve(directory,manifest.sharedData):directory
const snapshotPath=join(dataDirectory,'analiza.json')
const iso=ms=>new Date(ms).toISOString()
const exclusiveBar=5*60_000
const minute=60_000
const holidays=new Set('2026-11-26 2026-12-25 2027-01-01 2027-01-18 2027-02-15 2027-03-26 2027-05-31 2027-06-18 2027-07-05 2027-09-06 2027-11-25 2027-12-24 2028-01-17 2028-02-21 2028-04-14 2028-05-29 2028-06-19 2028-07-04 2028-09-04 2028-11-23 2028-12-25'.split(' '))
const early=new Set('2026-11-27 2026-12-24 2027-11-26 2028-07-03 2028-11-24'.split(' '))
export const openDay=day=>isWeekday(day)&&!holidays.has(day)
const dayShift=(day,n)=>iso(Date.parse(day+'T12:00Z')+n*86_400_000).slice(0,10)
export const reviewStart=day=>regularOpen(day)-30*minute
export const closeSession=day=>regularOpen(day)+(early.has(day)?210:390)*minute
export const firstDay='2026-11-23'
const closedStatus=new Set(['pending','open'])
const active=order=>closedStatus.has(order.status)

function previousSession(day) {
    let previous=dayShift(day,-1)
    while(!openDay(previous)) previous=dayShift(previous,-1)
    return previous
}

function ownsSharedResearch() {
    return (!isVariant || manifest?.arena) && mainFolderOf(arenaRoot) === directory
}

function retailSession() {
    return createRetailSession({root:arenaRoot,mode:retailMode,openDay,closeSession,previousSession,
        isOwner:ownsSharedResearch,
        studyActive:day=>{
            const {versions}=arenaState(arenaRoot)
            const arms=[versions['detal-dane'],versions['detal-reakcje']]
            return arms.every(arm=>arm?.startDay&&arm.startDay<=day)&&arms.some(arm=>arm.status==='aktywny')
        }})
}
export function scheduleDays(through,from=firstDay) {
    const days=[]
    for(let day=from;day<=dayShift(through,12);day=nextDay(day)) if(openDay(day)) days.push(day)
    return days
}

function blank() {return {version:1,engine:null,queue:null,decisionDay:null,nextAt:null,wake:[],reviewPending:false,startedAt:null,error:null}}

function writeAtomic(file,value) {
    const temp=file+'.'+process.pid+'.tmp'
    writeFileSync(temp,JSON.stringify(value,null,2)+'\n','utf8')
    renameSync(temp,file)
}
function load() {return existsSync(storePath)?read(storePath):blank()}
function panelBasis() {
    const path=join(directory,'panel.html')
    if(!existsSync(path)) return undefined
    return JSON.parse(readFileSync(path,'utf8').match(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/)[1])
}
async function publish(book,engine,status,now) {
    book.view=viewOf(book,engine,status,now)
    writeAtomic(storePath,book)
    try {syncTrialFindings(book)} catch(error) {console.error('Zapis wniosków 5 min · '+error.message)}
    publishHeartbeat(book.view,now)
    if(!isVariant) {
        try {await locked(()=>renderPanel())}
        catch(error) {if(error.code!=='EEXIST') console.error('Publikacja HTML do ponowienia · '+error.message)}
    }
}

function publishHeartbeat(view,now) {
    let retailView={}
    try {retailView=activeRetailSession?.dashboard()??{}}
    catch(error) {console.error('Odczyt próby detalu do ponowienia · '+error.message)}
    try {
        const roots=[directory]
        if(manifest?.arena && mainFolderOf(arenaRoot)===resolve(directory)) roots.push(arenaRoot)
        const encoded=JSON.stringify({...view,...retailView,heartbeatAt:iso(now)})
        for(const root of roots) {
            const file=join(root,'portfel-5m-panel.js'), temp=file+'.'+process.pid+'.tmp'
            writeFileSync(temp,'window.paperIntradaySnapshot='+encoded+';\n','utf8')
            renameSync(temp,file)
        }
    } catch(error) {console.error('Publikacja stanu portfela do ponowienia · '+error.message)}
}
function syncTrialFindings(book) {
    const completed=(book.experiments??[]).filter(trial=>trial.completedAt)
    if(!completed.length) return
    const file=join(directory,'WNIOSKI.md')
    const previous=existsSync(file)?readFileSync(file,'utf8'):''
    const findings=completed.flatMap(trial=>{
        const tag='<!-- intraday-5m '+trial.id+' '+trial.at+' -->'
        if(previous.includes(tag)) return []
        const day=nyDate.format(new Date(trial.completedAt))
        const label={promoted:'wdrożona',rejected:'odrzucona',superseded:'przerwana po zmianie kontroli'}[trial.status]
        const summary=trial.result
        const result=summary?['**'+trial.pairs.length+' par**',
            'kontrola '+summary.basePnlUsd+' USD i wariant '+summary.variantPnlUsd+' USD po kosztach',
            'różnica '+summary.deltaBps+' pb, p = '+summary.p.toPrecision(3)].join(', '):
            trial.pairs.length+' par przed zakończeniem, nowa polityka '+trial.supersededBy
        return [tag+'\n## '+day+' — hipoteza 5 min '+trial.id+' '+label+'\n\n'+result+'.\n']
    })
    if(findings.length) appendFileSync(file,'\n'+findings.join('\n'),'utf8')
}

function accountAt(engine=null,state=null) {
    return engine&&state?engine.account(state):{equity:10_000,free:10_000,realized:0,markToMarket:0,reserved:0}
}
export function viewOf(book,engine,status,now) {
    const state=book.engine
    const positions=(state?.orders??[]).filter(active).map(row=>({
        id:row.orderId,symbol:row.symbol,side:row.side,status:row.status,budget:row.budgetUsd,
        entry:row.entry?.price??row.terms.price??null,entryType:row.terms.type,stop:row.stopLoss,target:row.takeProfit,
        expires:row.status==='pending'?iso(row.expiresAt):null,hold:row.holdSessions,
        last:engine&&state?engine.mark(state,row.symbol):null,
    }))
    const decisions=(state?.log??[]).slice(-8).reverse().map(row=>({at:row.at,submittedAt:row.submittedAt,effectiveAt:row.effectiveAt,
        mode:row.decision.mode,notes:row.decision.notes,actions:row.decision.actions.map(a=>[a.id,a.action]),
        researchCount:row.decision.research?.filter(x=>x.used).length??0}))
    const fills=(state?.orders??[]).filter(row=>row.exit).slice(-12).reverse().map(row=>({
        symbol:row.symbol,side:row.side,enteredAt:row.entry.bar,exitAt:row.exit.bar,reason:row.exit.reason,pnl:row.exit.pnl,
    }))
    const account=engine||!book.view?accountAt(engine,state):Object.fromEntries(Object.keys(accountAt()).map(key=>[key,book.view[key]]))
    return {...account,model:'GPT-6.2 Sol · xhigh',researchModel:'GPT-6 Luna · max',
        status,updatedAt:iso(now),startAt:iso(reviewStart(firstDay)),lastBar:state?.seen?iso(regularOpen(engine?.currentDay(state)??book.view?.day)+state.seen*exclusiveBar):book.view?.lastBar??null,
        day:engine&&state?engine.currentDay(state):book.view?.day??null,
        nextAt:book.nextAt?iso(book.nextAt):null,positions,decisions,fills,
        pendingDecision:book.queue?{at:iso(book.queue.effectiveAt),actions:book.queue.decision.actions.map(a=>[a.id,a.action])}:null,
        dataGaps:(book.dataGaps??[]).filter(g=>!g.recoveredAt).slice(-6),
        sourceHealth:book.sourceHealth??{},experiments:experimentsOf(book),error:book.error}
}

function eventAt(row){return Math.max(Date.parse(row.at),Date.parse(row.accessibleAt??row.at))}
function watchEvents(book,engine,before,now) {
    const events=book.engine.events.slice(before)
    if(events.some(e=>book.wake.includes(e.kind))) book.reviewPending=true
    const visibleThrough=Math.floor(now/exclusiveBar)*exclusiveBar
    if(book.wake.includes('news')&&engine.news.some(n=>eventAt(n)>book.lastInputAt&&eventAt(n)<=visibleThrough)) book.reviewPending=true
}

function rebaseAtOpen(engine,state,day,source) {
    state.appliedSplits??=[]
    for(const order of state.orders.filter(active)) {
        if(order.createdAt&&nyDate.format(new Date(order.createdAt))===day) continue
        const key=day+' '+order.orderId
        const factor=Object.values(source[order.symbol]?.splits??{}).filter(s=>nyDate.format(new Date(s.date*1000))===day)
            .reduce((n,s)=>n*s.numerator/s.denominator,1)
        if(!Number.isFinite(factor)||factor<=0||factor===1||state.appliedSplits.includes(key)) continue
        delete order.entryReview
        for(const field of ['stopLoss','takeProfit']) if(Number.isFinite(order[field])) order[field]/=factor
        for(const field of ['price','minPrice','maxPrice']) if(Number.isFinite(order.terms[field])) order.terms[field]/=factor
        if(order.entry){order.entry.price/=factor;order.entry.cost/=factor;order.entry.shares*=factor;order.dividends/=factor}
        state.appliedSplits.push(key)
    }
}

function archiveDay(state,day,sink) {
    const log=state.log.filter(row=>row.day===day)
    if(log.length&&sink) sink(day,log)
    if(sink) state.log=state.log.slice(-8)
}

function placeBeforeOpen(book,engine,state,day,submittedAt,plan) {
    const {research,evidence,...instructions}=plan.decision
    const next=engine.apply({...state,cursor:submittedAt},{...instructions,next:'next',wake:[]},{forecast:'optional'})
    const touched=new Set(instructions.actions.map(a=>a.id))
    book.openingTrials=(book.openingTrials??[]).filter(row=>!touched.has(row.symbol)&&next.orders.some(o=>o.orderId===row.orderId&&o.status==='pending'))
    for(const candidate of plan.candidates??[]) {
        const order=next.orders.findLast(o=>o.id===candidate.base.id&&o.status==='pending')
        if(order) book.openingTrials.push({day,symbol:order.id,orderId:order.orderId,decisionNumber:plan.decisionNumber,candidates:[candidate]})
    }
    return next
}

export function reconcile(book,engine,source,now,{archive}={}) {
    if(!book.engine) book.engine=engine.newState()
    let s=book.engine, blocked=null
    const today=nyDate.format(new Date(now))
    const seenBefore=s.events.length
    for(const gap of book.dataGaps??[]) {
        const index=(Date.parse(gap.at)-regularOpen(gap.day))/exclusiveBar
        if(!gap.recoveredAt&&gap.symbols.every(id=>engine.bars[id]?.[gap.day]?.[index])) gap.recoveredAt=iso(now)
    }
    while(engine.currentDay(s)<=today) {
        const day=engine.currentDay(s)
        if(s.seen===0) rebaseAtOpen(engine,s,day,source)
        const open=regularOpen(day), close=closeSession(day)
        if(day===today&&now<open&&!s.seen&&book.queue?.effectiveAt===open) {
            // Upgrade a pending pre-open decision saved by an earlier runner.
            const plan=book.queue
            const log=s.log.findLast(row=>row.i===plan.decisionNumber)
            const received=Date.parse(log?.submittedAt)
            const at=Number.isFinite(received)?Math.min(received,now):now
            try {
                try {s=placeBeforeOpen(book,engine,s,day,at,plan)}
                catch(error) {
                    if(!plan.fallback) throw error
                    s=placeBeforeOpen(book,engine,s,day,at,{...plan,decision:plan.fallback,candidates:[]})
                    s.events.push({kind:'policy-fallback',at:iso(at),day,reason:error.message})
                }
            } catch(error) {
                s.events.push({kind:'decision-rejected',at:iso(now),day,reason:error.message})
                book.reviewPending=true
            }
            book.engine=s
            book.queue=null
        }
        for(let i=s.seen;i<engine.barCount(day);i++) {
            const barAt=open+i*exclusiveBar
            if(barAt+exclusiveBar>now) break
            const due=book.queue&&book.queue.effectiveAt<=barAt
            const symbols=new Set(['SPY',...s.orders.filter(active).map(o=>o.symbol),
                ...(due?book.queue.decision.actions.map(x=>x.id):[])])
            const missing=[...symbols].filter(symbol=>!engine.bars[symbol]?.[day]?.[i])
            if(missing.length) {
                if(day<today&&s.seen===0&&!s.orders.some(active)&&!due) {
                    // A new empty account may start after the provider's history window.
                    if(!engine.bars.SPY?.[day]?.some(Boolean)&&!book.decisionDay) {
                        s.seen=engine.barCount(day)
                        s.cursor=close
                        break
                    }
                }
                const at=iso(barAt)
                book.dataGaps??=[]
                let gap=book.dataGaps.find(g=>g.at===at)
                if(!gap) {
                    gap={day,at,symbols:missing,firstSeen:iso(now)}
                    book.dataGaps.push(gap)
                } else gap.symbols=[...new Set([...gap.symbols,...missing])]
                // SPY is an indicator. A missing SPY print cannot change a stock fill.
                // A missing stock price can, so keep its exact bar pending until backfill.
                if(missing.some(id=>id!=='SPY') || (day===today && now-barAt<3*exclusiveBar)) {
                    blocked={day,at,symbols:missing}
                    break
                }
                gap.skippedBenchmark=true
            }
            if(due) {
                const queued=book.queue
                book.queue=null
                try {
                    const before={...s,cursor:barAt}
                    const applyDecision=decision=>{
                        const {research,evidence,...actions}=decision
                        // Pełna walidacja (z wymogiem prognozy) odbyła się w storeDecision; kolejka sprzed wdrożenia prognoz nie może przez to przepaść.
                        return engine.apply(before,{...actions,next:'next',wake:[]},{forecast:'optional'})
                    }
                    let applied=true
                    try {s=applyDecision(queued.decision)} catch(error) {
                        if(!queued.fallback) throw error
                        s=applyDecision(queued.fallback)
                        applied=false
                        s.events.push({kind:'policy-fallback',at:iso(barAt),day,reason:error.message})
                    }
                    if(applied) enrollTrials(book,engine,before,queued.candidates??[],queued.decisionNumber)
                    book.engine=s
                } catch(error) {
                    s.events.push({kind:'decision-rejected',at:iso(barAt),day,reason:error.message})
                    book.error='Decyzja straciła aktualność · '+error.message
                    book.reviewPending=true
                }
            }
            if(i===0&&book.openingTrials?.length) {
                for(const row of book.openingTrials) {
                    if(row.day===day && s.orders.some(o=>o.orderId===row.orderId&&o.status==='pending')) {
                        enrollTrials(book,engine,{...s,cursor:barAt},row.candidates,row.decisionNumber)
                    }
                }
                book.openingTrials=[]
            }
            engine.processBar(s,i)
        }
        if(blocked||s.seen<engine.barCount(day)||day===today) break
        archiveDay(s,day,archive)
        if(s.dayIndex+1>=engine.days.length) break
        s.dayIndex++
        s.seen=0
        s.cursor=engine.firstReview(engine.currentDay(s))
        s.reviewReason=['nowa sesja']
    }
    book.engine=s
    settleTrials(book,engine,source,now,today,rebaseAtOpen)
    settlePassed(book,engine,now)
    watchEvents(book,engine,seenBefore,now)
    return blocked
}

function supplemental() {
    try {
        const report=read(snapshotPath)
        const at=iso(Math.max(Date.parse(report.availableAt??report.at),statSync(snapshotPath).mtimeMs))
        const saved=decisionContext({},report,Date.parse(at))
        return {at,regime:report.regime,prediction:saved.prediction.map(compactPrediction),
            sources:{social:saved.social.slice(0,8),substack:saved.substack.slice(0,6),videos:saved.videos.slice(0,6),
                optionSignals:saved.optionSignals.slice(0,12),hyperliquid:saved.hyperliquid,errors:saved.errors},
            research:Object.fromEntries(Object.entries(report.research??{}).map(([id,row])=>[id,{
                evidence:row.datedEvidence,recentFilings:row.filings?.rows?.slice(0,2),estimates:row.estimates,valuation:row.valuation,capital:saved.capital[id],
                newsReactions:row.newsReactions?{...row.newsReactions,events:row.newsReactions.events?.slice(0,3)}:null
            }]))}
    } catch {return null}
}

function contextAt(data,cutoff) {
    const base=(data.reports??[data.supplemental]).findLast(r=>r&&Date.parse(r.at)<=cutoff)
    const current=Object.entries(data.extras??{}).flatMap(([name,versions])=>{
        const row=versions.findLast(v=>Date.parse(v.at)<=cutoff)
        return row?[[name,row]]:[]
    })
    if(!base&&!current.length) return null
    const result={...base,at:base?.at??null,sources:{...base?.sources},prediction:base?.prediction??[],sourceTimes:{}}
    const fields={x:'social',options:'optionSignals',substack:'substack',hyperliquid:'hyperliquid'}
    for(const [name,row] of current) {
        if(name==='polymarket') result.prediction=row.value
        else if(name==='options') {
            const fresh=new Set(row.value.map(x=>x.id))
            result.sources.optionSignals=[...row.value,...(result.sources.optionSignals??[]).filter(x=>!fresh.has(x.id))].slice(0,24)
        }
        else result.sources[fields[name]]=row.value
        result.sourceTimes[name]=row.at
    }
    return result
}

export function packOf(engine,state,now,data,book,retailSession=null) {
    const d=engine.currentDay(state), p=engine.packet(state)
    // Keep company headlines visible even when a large number of macro updates arrived later.
    const recentIds=new Set(p.news.slice(-35).map(row=>row.id))
    for(const symbol of traded) {
        for(const row of p.news.filter(item=>item.ids.includes(symbol)).slice(-2)) recentIds.add(row.id)
    }
    const recent=p.news.filter(row=>recentIds.has(row.id))
    const candles=Object.fromEntries([...traded,...engine.indexes].map(symbol=>[symbol,engine.candleHistory(state,symbol)]))
    const knownReport=contextAt(data,state.cursor)
    const retail=retailSession?.packet(state.cursor,traded)
    const {valuations,valuationRefs}=valuationPacket({history:data.history??{},source:data.source??{},
        consensusHistory:data.consensusHistory??{},asOf:state.cursor,day:d,seen:state.seen,usClose:closeSession})
    const refs=Object.entries({x:knownReport?.sources.social?.length,options:knownReport?.sources.optionSignals?.length,
        substack:knownReport?.sources.substack?.length,hyperliquid:knownReport?.sources.hyperliquid?.accounts?.some(a=>a.address&&a.coverage?.length),
        videos:knownReport?.sources.videos?.length,polymarket:knownReport?.prediction.some(r=>r.events?.length)})
        .filter(([,present])=>present).map(([id])=>id).concat(valuationRefs,retail?.evidenceIds??[])
    const knownHealth=Object.fromEntries(Object.entries(data.healthHistory??{}).map(([id,checks])=>
        [id,checks.findLast(row=>Date.parse(row.checkedAt)<=state.cursor)??{status:'pending',lastSuccessAt:null}]))
    const sourceErrors={...data.errors}
    for(const [name,row] of Object.entries(knownHealth)) {
        if(row.detail) sourceErrors[name]=row.detail
        else delete sourceErrors[name]
    }
    const recentNewsReactions=Object.fromEntries(traded.map(symbol=>[symbol,p.news.filter(row=>row.reactions[symbol]).slice(-3)
        .map(row=>({id:row.id,at:row.at,text:row.text,url:row.url,reaction:row.reactions[symbol]}))]))
    const priorDecisions=state.log.slice(-5).map(row=>({at:row.at,notes:row.decision.notes,lesson:row.lesson,
        actions:row.decision.actions.map(a=>({id:a.id,action:a.action}))}))
    const feedback=feedbackOf(book,state,p.at), experiments=experimentsOf(book)
    const evidenceIds=[...engine.evidenceIds(state,recent),...refs,...feedback.results.map(row=>row.id),
        ...experiments.trials.map(row=>row.id),...(experiments.policies??[]).map(row=>row.id)]
    return {...p,news:recent,closeEt:engine.time(closeSession(d)),sourceErrors,sourceRefs:refs,evidenceIds,sourceHealth:data.healthHistory?knownHealth:data.health??{},
        dataGaps:(book.dataGaps??[]).filter(g=>!g.recoveredAt).slice(-10),supplemental:knownReport,
        candles,valuations,...(retail?{retail}:{}),recentNewsReactions,priorDecisions,experiments,feedback,newsArchiveSize:data.newsCount,
        capturedAt:iso(now)}
}

export function storeDecision(book,engine,input,output,now) {
    const decision=structuredClone(output.decision)
    let s=book.engine
    const day=engine.currentDay(s)
    assert.ok(['trade','watch','done'].includes(decision.mode),'Brak trybu decyzji Sola.')
    if(decision.mode==='done') decision.next='next'
    const extraEvidence=[
        ...(input.sourceRefs??[]),
        ...(input.feedback?.results??[]).map(row=>row.id),
        ...(input.experiments?.trials??[]).map(row=>row.id),
        ...(input.experiments?.policies??[]).map(row=>row.id)
    ]
    const validation={extraEvidence}
    engine.apply(s,decision,validation)
    const requested=decision.next==='next'?engine.firstReview(engine.days[s.dayIndex+1]):engine.stamp(day,decision.next)
    const effectiveAt=Math.max(regularOpen(day),Math.ceil(now/exclusiveBar)*exclusiveBar)
    const modifies=decision.actions.length||decision.pending==='cancel'
    assert.ok(!modifies||effectiveAt<closeSession(day),'Decyzja dotarła po ostatniej dostępnej świecy sesji.')
    const plans=prepareOrders(book,engine,s,decision,input,day,validation)
    const decisionNumber=s.decisionCount+1
    if(modifies && now<regularOpen(day)) {
        s=placeBeforeOpen(book,engine,s,day,now,{...plans,decisionNumber})
        book.engine=s
    } else if(modifies) book.queue={effectiveAt,decision:plans.decision,decisionNumber,candidates:plans.candidates,
        ...(plans.applied.length?{fallback:decision}:{})}
    const previousHash=s.lastHash??s.log.at(-1)?.hash??null
    const lesson=recordLesson(book,input,decision.lesson,iso(now),decisionNumber)
    if(lesson.status==='saved') {
        const experiment=registerTrial(book,engine,lesson.id,decision.lesson.experiment,day,iso(now))
        if(experiment) lesson.experiment=experiment
    }
    const record={i:++s.decisionCount,day,at:input.at,submittedAt:iso(now),lesson,
        policyVersion:plans.policyVersion,appliedPolicies:plans.applied,proposedComparisons:plans.candidates,
        ...(plans.applied.length?{suggestedActions:decision.actions}:{}),
        effectiveAt:modifies?iso(effectiveAt):null,input,decision:plans.decision,trace:output.trace,previousHash}
    record.hash=createHash('sha256').update(JSON.stringify(record)).digest('hex')
    s.lastHash=record.hash
    s.log.push(record)
    registerPassed(book,engine,s,decision,{decisionNumber,submittedAt:now})
    s.reported=s.events.length
    book.nextAt=decision.next==='next'?requested:Math.max(requested,Math.ceil(now/exclusiveBar)*exclusiveBar)
    book.lastInputAt=Date.parse(input.at)
    book.wake=decision.wake??[]
    book.decisionDay=day
    book.reviewPending=false
    book.error=null
    return record
}

function previousVolumes(source,day) {
    return Object.fromEntries(Object.entries(source).map(([symbol,res])=>[symbol,{byDay:Object.fromEntries(
        Object.entries(res.byDay).filter(([d,rows])=>d<day&&rows.length===(closeSession(d)-regularOpen(d))/exclusiveBar)
            .map(([d,rows])=>[d,rows.map(bar=>bar.volume)]))}]))
}

function processAlive(pid) {
    if(!Number.isSafeInteger(pid)||pid<1) return false
    try {process.kill(pid,0);return true} catch(error) {return error.code==='EPERM'}
}
function acquire() {
    try{return openSync(lockPath,'wx')} catch(error) {
        if(error.code!=='EEXIST') throw error
        let owner
        try {owner=read(lockPath)} catch {return null}
        if(processAlive(owner.pid)) return null
        unlinkSync(lockPath)
        return openSync(lockPath,'wx')
    }
}
function reportError(book,error) {book.error=String(error.message??error).slice(0,400)}

async function runDay() {
    const fd=acquire()
    if(fd===null) return
    writeFileSync(fd,JSON.stringify({pid:process.pid,at:new Date().toISOString()}))
    closeSync(fd)
    const start=new Date()
    const day=nyDate.format(start), paused=pausedSol()
    let heartbeat
    try {
        if(paused&&isVariant || !isVariant&&mainFolderOf(directory)!==resolve(directory)) return
        if(day<firstDay||!openDay(day)||+start>=closeSession(day)+20*minute) return
        if(!paused&&ownsSharedResearch()) startRetailAssessment(arenaRoot,previousSession(day))
        mkdirSync(runtime,{recursive:true})
        const calendar=scheduleDays(day)
        const warmup=[]
        for(let d=dayShift(firstDay,-15);d<firstDay;d=nextDay(d)) if(openDay(d)) warmup.push(d)
        const newsJournal=openNewsJournal(join(runtime,'newsy.jsonl'))
        seedArchivedNews(newsJournal,dataDirectory,start)
        const consensusJournal=openConsensusJournal({directory,sharedDirectory:dataDirectory})
        const retail=paused?null:retailSession()
        activeRetailSession=retail
        let book=load(), engine=null
        const feed=createLiveFeed({closeSession,firstDay:warmup[0]??firstDay,contextSource:supplemental,
            extraSource:paused?null:(now,report)=>sessionSources(now,report,{onSocial:retail.recordSocial}),newsJournal,consensusJournal,initialHealth:book.sourceHealth,
            candleDir:join(runtime,'swiece'),resumeDay:calendar[book.engine?.dayIndex??0]})
        book.startedAt??=start.toISOString()
        await publish(book,engine,paused?'Sol wstrzymany':'Przed sesją',+start)
        heartbeat=setInterval(()=>publishHeartbeat(book.view,Date.now()),30_000)
        heartbeat.unref()
        while(Date.now()<closeSession(day)+20*minute) {
            const captured=new Date()
            retail?.refresh().catch(error=>console.error('Źródła detalu · '+error.message))
            try {
                const data=await feed.read(captured,[...warmup,...calendar],previousSession(day),book.dataGaps??[])
                if(paused) {
                    book.sourceHealth=data.health??{}
                    book.error=null
                    await publish(book,null,'Sol wstrzymany',Date.now())
                    await sleep(45_000)
                    continue
                }
                try {retail.tick({day,data})} catch(error) {console.error('Próba prognoz MU · '+error.message)}
                book.sourceHealth=data.health??{}
                engine=createIntradayEngine({...data,calendar,live:true,sessionClose:closeSession,
                    context:{volume:previousVolumes(data.source,firstDay),earningsCalendar:data.earningsCalendar}})
                const now=Date.now()
                const blocked=reconcile(book,engine,data.source,+captured,{archive:(d,log)=>writeAtomic(join(runtime,d+'.json'),log)})
                const s=book.engine
                const current=engine.currentDay(s)
                // The visible cutoff advances only to a time already reached on the clock.
                const clock=Math.max(s.cursor,Math.min(closeSession(day),Math.floor(+captured/exclusiveBar)*exclusiveBar))
                const due=now>=reviewStart(day)&&now<closeSession(day)&&current===day&&!book.queue&&
                    (book.decisionDay!==day||clock>book.lastInputAt&&(book.reviewPending||now>=book.nextAt))
                const lateBars=Boolean(blocked)||data.history.SPY?.bars.at(-1)?.date!==previousSession(day)
                if(due&&!lateBars) {
                    s.cursor=clock
                    book.error=null
                    const input=packOf(engine,s,+captured,data,book,retail)
                    await publish(book,engine,'Sol analizuje',now)
                    try {
                        const output=await modelDecision(engine,s,input,{cwd:runtime})
                        storeDecision(book,engine,input,output,Date.now())
                    } catch(error) {
                        reportError(book,error)
                        book.reviewPending=false
                        book.nextAt=Date.now()+2*minute
                        book.decisionDay=day
                        book.wake=[]
                    }
                } else if(lateBars) book.error=blocked?'Oczekiwanie na świece · '+blocked.day+' '+engine.time(Date.parse(blocked.at))+' ET · '+blocked.symbols.join(', '):'Oczekiwanie na ostatnie dzienne zamknięcie SPY'
                else if(!due&&book.error?.startsWith('Oczekiwanie na świece')) book.error=null
                const finished=current===day&&s.seen===engine.barCount(day)
                if(finished) book.nextAt=engine.firstReview(calendar[s.dayIndex+1])
                await publish(book,engine,finished?'Sesja rozliczona':book.error?'Uwaga':now<reviewStart(day)?'Przed sesją':'Obserwuje',Date.now())
                if(finished) {
                    archiveDay(s,day,(d,records)=>writeAtomic(join(runtime,d+'.json'),records))
                    if(ownsSharedResearch()&&existsSync(join(arenaRoot,'arena','stan.json'))) {
                        try {await (await import('./arena.mjs')).collectCandles(arenaRoot,day,{symbols:[...traded]})} catch(error) {console.error('Arena · zapis świec · '+error.message)}
                        startRetailAssessment(arenaRoot,day)
                    }
                    break
                }
            } catch(error) {
                try {retail?.tick({day,data:{}})} catch(researchError) {console.error('Próba prognoz MU · '+researchError.message)}
                reportError(book,error)
                await publish(book,engine,'Uwaga',Date.now())
            }
            await sleep(45_000)
        }
        if(!paused&&book.engine?.daily.at(-1)?.day!==day && Date.now()>=closeSession(day)+20*minute) {
            await publish(book,engine,'Sesja niepełna',Date.now())
            if(ownsSharedResearch()) startRetailAssessment(arenaRoot,day)
        }
    } finally {
        clearInterval(heartbeat)
        try {await activeRetailSession?.finish()} finally {
            activeRetailSession=null
            if(existsSync(lockPath)) unlinkSync(lockPath)
        }
    }
}

async function startWorker() {
    const now=Date.now()
    const day=nyDate.format(new Date(now))
    if(day<firstDay||!openDay(day)||now>=closeSession(day)+20*minute) {
        console.log('Poza terminem uruchomienia sesji papierowej.')
        return
    }
    if(!isVariant) {
        try { (await import('./intraday-d.mjs')).startTrialStudies() }
        catch(error) { console.error('Próby A i D · '+error.message) }
    }
    if(isVariant&&pausedSol()) return
    if(!pausedSol()&&!isVariant&&existsSync(join(directory,'arena','stan.json'))) {
        for(const line of await startActiveRunners(directory)) console.log('Arena · '+line)
        if(mainFolderOf(directory)!==resolve(directory)) {console.log('Ta wersja została wycofana w arenie; główną jest '+mainFolderOf(directory)+'.');return}
    }
    try {if(processAlive(read(lockPath).pid)){console.log('Portfel 5 min już działa.');return}} catch {}
    mkdirSync(runtime,{recursive:true})
    const log=openSync(join(runtime,'runner.log'),'a')
    try {
        const processRunner=spawn(process.execPath,[fileURLToPath(import.meta.url),'run'],
            {cwd:directory,detached:true,windowsHide:true,stdio:['ignore',log,log]})
        await new Promise((resolve,reject)=>{processRunner.once('spawn',resolve);processRunner.once('error',reject)})
        processRunner.unref()
        for(let i=0;i<20;i++) {
            try {if(processAlive(read(lockPath).pid)){console.log(pausedSol()?'Uruchomiono dane 5 min dla A/C/D.':'Uruchomiony główny portfel 5 min.');return}} catch {}
            await sleep(250)
        }
        throw new Error('Runner nie potwierdził startu. Sprawdź runner.log.')
    } finally {closeSync(log)}
}

export async function readValuations(args=[],{loadMarket=marketData,openJournal=openConsensusJournal,clock=()=>new Date()}={}) {
    const symbols=args.filter(arg=>arg!=='--odswiez')
    if(symbols.length>1||args.length-symbols.length>1) throw new Error('Składnia: papier intraday wyceny [SYMBOL] [--odswiez]')
    const symbol=symbols[0]?.toUpperCase()
    if(symbol&&!valuationSymbols.includes(symbol)) throw new Error('Symbol poza zakresem wycen: '+symbols[0])
    const journal=openJournal({directory,sharedDirectory:dataDirectory})
    const now=clock()
    const [market,refresh]=await Promise.all([loadMarket(symbol?[symbol]:valuationSymbols,now),
        args.includes('--odswiez')?journal.refresh(now,{force:true}):null])
    const cutoff=clock()
    const {valuations}=valuationPacket({history:market.data,source:{},consensusHistory:journal.histories(),
        asOf:+cutoff,day:nyDate.format(cutoff),seen:0,usClose:closeSession})
    const sourceErrors=market.errors??{}
    return {asOf:cutoff.toISOString(),...(symbol?{symbol,valuation:valuations[symbol],sourceError:sourceErrors[symbol]??null}:{valuations,sourceErrors}),
        ...(refresh?{refresh}:{})}
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url) {
    const [mode='status',...args]=process.argv.slice(process.argv[2]==='intraday'?3:2)
    try {
        if(mode==='run') await runDay()
        else if(mode==='start') await startWorker()
        else if(mode==='detal') {
            const options=args.filter(arg=>arg.startsWith('--'))
            const symbols=args.filter(arg=>!arg.startsWith('--')).map(arg=>arg.toUpperCase())
            if(options.some(arg=>arg!=='--odswiez')||options.length>1||symbols.some(symbol=>!traded.includes(symbol))) {
                throw new Error('Składnia: papier intraday detal [SYMBOL ...] [--odswiez]')
            }
            const retail=retailSession()
            if(options.includes('--odswiez')) {
                if(!ownsSharedResearch()) throw new Error('Wspólne źródła uaktualnia aktualna główna wersja Areny.')
                const {watchX}=await import('./x.mjs')
                await Promise.all([retail.refresh({force:true}),watchX(new Date()).then(retail.recordSocial)])
            }
            console.log(JSON.stringify(retail.journal.contextAt(Date.now(),symbols.length?symbols:traded,'dane'),null,2))
        }
        else if(mode==='wyceny') console.log(JSON.stringify(await readValuations(args),null,2))
        else if(mode==='init') {
            if(!existsSync(storePath)) await publish(blank(),null,'Zaplanowany',Date.now())
            else await locked(()=>renderPanel(panelBasis()))
        } else if(mode==='status') {
            const book=load()
            console.log(JSON.stringify({...(book.view??{status:'Zaplanowany',startAt:iso(reviewStart(firstDay)),...accountAt()}),experiments:experimentsOf(book)},null,2))
        }
        else throw new Error('Składnia: papier intraday status | start | wyceny [SYMBOL] [--odswiez] | detal [SYMBOL ...] [--odswiez]')
    } catch(error) {console.error(error.message);process.exitCode=1}
}
