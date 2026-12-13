import { loadEarningsCalendar, normalizeNews, openNewsJournal } from './intraday-news.mjs'
import { download, marketData } from './papier.mjs'
import { news, marketNews } from './odczyt.mjs'
import { cik, filings } from './zrodla.mjs'
import { nyDate, regularOpen } from './sesje.mjs'
import { candleArchive } from './intraday-archiwum.mjs'

export const traded = ['VRT','MU','INTC','GOOGL','NBIS','SNDK','MSFT','AVGO','NVDA','GEV','MRVL','META','AMD']
const benchmarks = ['SPY','QQQ','SMH','^VIX','^VXN']
const korea = ['^KS11','005930.KS','000660.KS']
const barMs = 5*60_000
const hour = 60*60_000
const main = 'https://query1.finance.yahoo.com/v8/finance/chart/'
const backup = 'https://query2.finance.yahoo.com/v8/finance/chart/'
const fundingUrl = 'https://api.hyperliquid.xyz/info'

async function inBatches(items,size,load) {
    const results = {}
    for(let i=0;i<items.length;i+=size) {
        await Promise.all(items.slice(i,i+size).map(async key=>{
            try { results[key] = {value:await load(key)} }
            catch(error) { results[key] = {error:error.message} }
        }))
    }
    return results
}

export function decodeBars(result, symbol, observedAt, calendar, closeSession) {
    if(result?.meta?.symbol!==symbol) throw new Error('Brak potwierdzenia symbolu Yahoo.')
    const supportedDays=new Set(calendar)
    const q=result.indicators?.quote?.[0]
    if(!q) throw new Error('Brak świec Yahoo.')
    const byDay={}, splits=result.events?.splits??{}
    for(const [index,stamp] of (result.timestamp??[]).entries()) {
        const at=stamp*1000
        if(at+barMs>observedAt) continue
        const day=nyDate.format(new Date(at))
        if(!supportedDays.has(day)||at<regularOpen(day)||at+barMs>closeSession(day)||(at-regularOpen(day))%barMs) continue
        const [open,high,low,close]=[q.open?.[index],q.high?.[index],q.low?.[index],q.close?.[index]]
        if(![open,high,low,close].every(value=>Number.isFinite(value)&&value>0)||low>Math.min(open,close)||high<Math.max(open,close)) continue
        const row={at,open,high,low,close,volume:q.volume?.[index]??null}
        const rows=byDay[day]??=[]
        if(rows.at(-1)?.at!==at) rows.push(row)
    }
    return {byDay,splits}
}

async function candles(symbol,now,calendar,closeSession) {
    const query=encodeURIComponent(symbol)+'?range=5d&interval=5m&includePrePost=false&events=div%2Csplits'
    let issue
    for(const provider of [main,backup]){
        try {
            const data=JSON.parse(await download(provider+query,{timeout:7}))
            return {...decodeBars(data.chart?.result?.[0],symbol,now,calendar,closeSession),source:provider+query}
        } catch(error) { issue=error }
    }
    throw issue
}

async function headlineSnapshot(now, includeFilings, report) {
    const [companies,market,sec]=await Promise.allSettled([
        news(traded,5,now),marketNews(now),
        includeFilings?inBatches(traded.filter(s=>cik[s]),3,s=>filings(s,now,4)):Promise.resolve({}),
    ])
    const at=+now
    const rows=[]
    const groups=companies.value?.groups??{}
    for(const [symbol,g] of Object.entries(groups)) {
        for(const item of g.items??[]) rows.push(normalizeNews(item,item.directSymbols?.length?item.directSymbols:[symbol],'nagłówek spółki',at))
    }
    const broad=Array.isArray(market.value)?market.value:market.value?.items??Object.values(market.value?.groups??{}).flatMap(g=>g.items??[])
    for(const item of broad) rows.push(normalizeNews(item,[],'rynek i makro',at))
    for(const [symbol,n] of Object.entries(sec.value??{})) {
        for(const item of n.value?.rows??[]) {
            const earnings=item.items?.includes('2.02')
            const title=earnings?'Wyniki lub aktualizacja finansowa · '+item.form:(item.title??item.label??item.form)
            rows.push(normalizeNews({...item,title},[symbol],'SEC · '+item.form,at))
        }
    }
    for(const [name,response] of [['news',companies],['macro',market]]) {
        report(name,response.status==='rejected'?{feed:response.reason.message}:response.value?.errors??{},
            Object.keys(response.value?.groups??{}).length)
    }
    if(includeFilings) {
        const batch=Object.entries(sec.value??{})
        report('sec',sec.status==='rejected'?{feed:sec.reason.message}:Object.fromEntries(batch.filter(([,r])=>r.error).map(([id,r])=>[id,r.error])),
            batch.filter(([,r])=>r.value).length)
    }
    return rows.filter(Boolean)
}

async function fundingHistory(symbol,now,old) {
    const startTime=old?.length?old.at(-1).at-hour:now-17*24*hour
    const r=await fetch(fundingUrl,{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({type:'fundingHistory',coin:'xyz:'+symbol,startTime,endTime:now}),signal:AbortSignal.timeout(8500)})
    if(!r.ok) throw new Error('Funding HTTP '+r.status)
    const rows=await r.json()
    if(!Array.isArray(rows)) throw new Error('Brak szeregu fundingu.')
    const filled=new Map((old??[]).map(row=>[row.at,row]))
    for(const row of rows) if(Number.isFinite(row.time)&&row.time<=now&&Number.isFinite(Number(row.fundingRate))) {
        filled.set(row.time,{at:row.time,rate:Number(row.fundingRate)})
    }
    return [...filled.values()].sort((a,b)=>a.at-b.at).slice(-430)
}

function withCompletedSession(history,source,day,closeSession) {
    const open=regularOpen(day), close=closeSession(day)
    const count=(close-open)/barMs
    const rows={...history}
    for(const symbol of [...traded,...benchmarks.slice(0,3)]) {
        const entry=history[symbol]
        if(!entry?.bars?.length||entry.bars.at(-1).date>=day) continue
        const candles=source[symbol]?.byDay[day]??[]
        if(candles.length!==count||!candles.every((bar,i)=>bar.at===open+i*barMs)) continue
        const summary={date:day,open:candles[0].open,close:candles.at(-1).close,
            high:Math.max(...candles.map(b=>b.high)),low:Math.min(...candles.map(b=>b.low)),
            volume:candles.reduce((total,b)=>total+(b.volume??0),0),closeSource:'zamknięta sesja 5 min'}
        rows[symbol]={...entry,bars:[...entry.bars,summary],calendar:[...new Set([...(entry.calendar??[]),day])]}
    }
    return rows
}

export function createLiveFeed({closeSession,firstDay,contextSource=()=>null,extraSource=null,newsJournal=openNewsJournal(),candleDir=null,resumeDay=null,initialHealth={},consensusJournal=null}) {
    let history={}, historyDay, sources={}, funding={}
    let headlineAt=0,secAt=0,fundingAt=0,lastCalendarAt=0,quoteSlot=-1,earningsCalendar=null
    let dailyAt=0,reportAt=0,extraAt=0,extrasRunning=false
    let consensusAt=-Infinity,consensusRunning=false
    const errors={},health=structuredClone(initialHealth??{}),reports=[],extras={},retryAt=new Map()
    const healthHistory=Object.fromEntries(Object.entries(health).map(([key,row])=>[key,[row]]))
    const archive=candleArchive(candleDir)
    function record(name,attempt,issues={},covered=1,dataAt=null) {
        const missing=Object.keys(issues)
        const status=missing.length?(covered?'partial':'unavailable'):'ok'
        const checkedAt=new Date(Math.max(Date.now(),attempt)).toISOString()
        health[name]={status,checkedAt,lastSuccessAt:status==='ok'?checkedAt:health[name]?.lastSuccessAt??null,
            lastPartialAt:status==='partial'?checkedAt:health[name]?.lastPartialAt??null,missing,covered,dataAt}
        if(missing.length) errors[name]=Object.entries(issues).map(([key,value])=>key+' · '+value).join(' | ').slice(0,1200)
        else delete errors[name]
        const recent=healthHistory[name]??=[]
        health[name].detail=errors[name]??null
        recent.push({...health[name]})
        if(recent.length>6) recent.shift()
    }
    function startExtras(now) {
        if(!extraSource||extrasRunning||+now-extraAt<10*60_000) return
        extraAt=+now
        extrasRunning=true
        const apply=async(name,task)=>{
            try {
                const update=await task
                record(name,+now,update.errors,update.covered)
                if(update.covered>0||!Object.keys(update.errors??{}).length) {
                    const versions=extras[name]??=[]
                    const at=health[name].checkedAt
                    versions.push({at,value:update.value})
                    if(versions.length>3) versions.shift()
                    if(name==='x') newsJournal.add(update.value.flatMap(post=>{
                        const row=normalizeNews({...post,title:post.text,publisher:'X · @'+post.handle},post.tags??[],'obserwacja X',Date.parse(at))
                        return row?[row]:[]
                    }))
                }
            } catch(error) {record(name,+now,{feed:error.message},0)}
        }
        Promise.resolve().then(()=>Object.entries(extraSource(now,reports.at(-1))))
            .then(tasks=>Promise.all(tasks.map(([name,task])=>apply(name,task))))
            .catch(error=>record('external',+now,{feed:error.message},0))
            .finally(()=>{extrasRunning=false})
    }
    async function backfill(gaps,now) {
        const requests=new Map()
        for(const gap of gaps.filter(g=>!g.recoveredAt)) {
            for(const id of gap.symbols) {
                if(!(sources[id]?.byDay[gap.day]??[]).some(row=>row.at===Date.parse(gap.at))) {
                    const key=id+'/'+gap.day
                    if(!requests.has(key)) requests.set(key,{id,day:gap.day,needed:new Set()})
                    requests.get(key).needed.add(Date.parse(gap.at))
                }
            }
        }
        const eligible=[...requests.keys()].filter(k=>now-(retryAt.get(k)??0)>=2*60_000)
            .sort((a,b)=>(retryAt.get(a)??0)-(retryAt.get(b)??0)).slice(0,8)
        await inBatches(eligible,3,async key=>{
            retryAt.set(key,now)
            const {id,day,needed}=requests.get(key)
            const query=encodeURIComponent(id)+'?period1='+regularOpen(day)/1000+'&period2='+closeSession(day)/1000+'&interval=5m&includePrePost=false&events=div%2Csplits'
            let reason='Brak wymaganych świec w odpowiedzi dostawcy'
            for(const provider of [main,backup]) {
                try {
                    const raw=JSON.parse(await download(provider+query,{timeout:7}))
                    const update=decodeBars(raw.chart?.result?.[0],id,now,[day],closeSession)
                    archive.merge(sources,id,update)
                    if([...needed].every(at=>sources[id]?.byDay[day]?.some(row=>row.at===at))) {
                        delete errors['backfill '+key]
                        return
                    }
                } catch(error) {reason=error.message}
            }
            errors['backfill '+key]=reason
        })
        for(const key of retryAt.keys()) if(!requests.has(key)) {retryAt.delete(key);delete errors['backfill '+key]}
    }
    async function read(now,calendar,previousDay,gaps=[]) {
        const today=nyDate.format(now), timestamp=+now
        const report=(name,issues,covered,dataAt)=>record(name,timestamp,issues,covered,dataAt)
        if (consensusJournal && !consensusRunning && timestamp-consensusAt>=15*60_000) {
            consensusAt=timestamp
            consensusRunning=true
            Promise.resolve().then(()=>consensusJournal.refresh(now))
                .then(update=>report('consensus',update.errors,update.covered,update.latestAt??null))
                .catch(error=>report('consensus',{feed:error.message},0))
                .finally(()=>{consensusRunning=false})
        }
        if(historyDay!==today) {
            const recent=calendar.filter(d=>d<=today).slice(-10)
            const restoreDays=calendar.filter(d=>resumeDay&&d>=resumeDay&&d<=today)
            archive.restore(sources,new Set([...recent,...restoreDays,...gaps.filter(g=>!g.recoveredAt).map(g=>g.day)]))
        }
        if(historyDay!==today || (errors.history&&timestamp-dailyAt>=15*60_000)) {
            dailyAt=timestamp
            const daily=await marketData([...traded,...benchmarks.slice(0,3),...korea],now,true,{cutoff:previousDay})
            history=historyDay===today?{...history,...daily.data}:daily.data
            report('history',daily.errors,Object.keys(daily.data).length)
            if(!history.SPY?.bars?.length) throw new Error('Brak historii SPY potrzebnej do startu sesji.')
            historyDay=today
        }
        if(timestamp-reportAt>=3*60_000) {
            reportAt=timestamp
            try {
                const latest=contextSource()
                if(!latest) throw new Error('Brak odczytu analiza.json')
                if(!latest.at||!reports.length||reports.at(-1).at!==latest.at) {
                    reports.push(latest)
                    if(reports.length>2) reports.shift()
                }
                report('report',{},1,latest.at??null)
            } catch(error) {report('report',{file:error.message},0)}
        }
        startExtras(now)
        const slot=Math.floor((timestamp-20_000)/barMs)
        const lastClosed=sources.SPY?.byDay[today]?.at(-1)?.at+barMs
        const sessionExpected=Math.min(closeSession(today),Math.floor(timestamp/barMs)*barMs)
        const behind=timestamp>=regularOpen(today)+barMs&&!(lastClosed>=sessionExpected)
        if(slot!==quoteSlot||behind) {
            quoteSlot=slot
            const batch=await inBatches([...traded,...benchmarks],5,s=>candles(s,timestamp,calendar,closeSession))
            const issues={}
            for(const [symbol,result] of Object.entries(batch)) {
                if(!result.value) {issues[symbol]=result.error;continue}
                archive.merge(sources,symbol,result.value)
                if(calendar.includes(today)&&timestamp>=regularOpen(today)+3*barMs) {
                    const last=sources[symbol]?.byDay[today]?.at(-1)
                    if(!last||sessionExpected-last.at-barMs>=2*barMs) issues[symbol]='Brak aktualnych zamkniętych świec'
                }
            }
            const spy=sources.SPY?.byDay[today]?.at(-1)
            report('quotes',issues,Object.keys(batch).length-Object.keys(issues).length,spy?new Date(spy.at+barMs).toISOString():null)
        }
        await backfill(gaps,timestamp)
        try {archive.flush();delete errors.candleArchive} catch(error) {errors.candleArchive=error.message}
        const refreshSec=timestamp-secAt>=45*60_000 || (errors.sec&&timestamp-secAt>=5*60_000)
        const updates=[]
        if(timestamp-headlineAt>=3*60_000) {
            headlineAt=timestamp
            if(refreshSec) secAt=timestamp
            updates.push(headlineSnapshot(now,refreshSec,report).then(rows=>{
                const accessibleAt=new Date(Math.max(Date.now(),timestamp)).toISOString()
                newsJournal.add(rows.filter(row=>Date.parse(row.at)>=timestamp-30*24*hour).map(row=>({...row,accessibleAt})))
                delete errors.newsJournal
            }).catch(e=>{errors.newsJournal=e.message}))
        }
        const interval=errors.earnings?30*60_000:4*hour
        if(timestamp-lastCalendarAt>=interval) {
            lastCalendarAt=timestamp
            updates.push(loadEarningsCalendar(now,traded).then(value=>{
                const observedAt=new Date(Math.max(Date.now(),timestamp)).toISOString()
                const missing=value.coverage.missing
                report('earnings',Object.fromEntries(missing.map(d=>[d,'brak odpowiedzi'])),(value.coverage.requested??missing.length)-missing.length)
                earningsCalendar={...value,observedAt,events:value.events.map(row=>row.observedAt?{...row,observedAt}:row)}
            }).catch(e=>report('earnings',{feed:e.message},0)))
        }
        if(timestamp-fundingAt>=(errors.funding?5*60_000:hour)) {
            fundingAt=timestamp
            updates.push(inBatches(traded.filter(s=>s!=='VRT'),4,s=>fundingHistory(s,timestamp,funding[s])).then(rows=>{
                const issues={}
                let covered=0
                for(const [symbol,r] of Object.entries(rows)) {
                    if(r.value) funding[symbol]=r.value
                    if(!r.value?.length || timestamp-r.value.at(-1).at>2*hour) issues[symbol]=r.error??'Brak aktualnej stawki'
                    else covered++
                }
                report('funding',issues,covered)
            }).catch(e=>report('funding',{feed:e.message},0)))
        }
        await Promise.all(updates)
        history=withCompletedSession(history,sources,previousDay,closeSession)
        return {source:sources,history,funding,events:newsJournal.at(now),errors:{...errors},health:structuredClone(health),
            healthHistory:structuredClone(healthHistory),supplemental:reports.at(-1)??null,reports:[...reports],
            extras:structuredClone(extras),earningsCalendar,newsCount:newsJournal.size,consensusHistory:consensusJournal?.histories()??{}}
    }
    return {read}
}

