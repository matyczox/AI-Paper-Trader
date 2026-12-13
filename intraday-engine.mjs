import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { indicators } from './papier.mjs'
import { borrowFraction, fillPrice } from './kierunek.mjs'
import { nyDate, regularOpen, regularClose } from './sesje.mjs'
import { reactionBenchmark } from './reakcje-news.mjs'

export function createIntradayEngine({source,history,funding={},events=[],context={},calendar=null,live=false,sessionClose=regularClose,requireForecast=live}) {
    const targets = {N3:['S09'],N6:['S06'],N8:['S09'],N9:['S13']}
    const news = [...events, ...(context.news??[])].map(row=>({...row,ids:row.ids??targets[row.id]??[]}))
        .sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))
    assert.ok(news.every(row=>row.id && Number.isFinite(Date.parse(row.at)) && row.url?.startsWith('https://')))
    assert.equal(new Set(news.map(row=>row.id)).size,news.length)
    const days = calendar ?? Object.keys(source.SPY.byDay).sort()
    const baselineDay = history.SPY.bars.findLast(row=>row.date<days[0]).date
    const symbols = ['VRT','MU','INTC','GOOGL','NBIS','SNDK','MSFT','AVGO','NVDA','GEV','MRVL','META','AMD']
    const sectors = ['chłodzenie DC','pamięci','CPU i foundry','hyperscaler/wyszukiwarka','chmura GPU',
        'pamięci flash','hyperscaler/oprogramowanie','ASIC i sieci DC','GPU i sieci AI','energetyka i sieci',
        'układy sieciowe i optyczne','reklamy/platformy','CPU i akceleratory']
    const codes = Object.fromEntries(symbols.map((s,i)=>[live ? s : 'S'+String(i+1).padStart(2,'0'),s]))
    const indexes = ['SPY','QQQ','SMH','^VIX','^VXN']
    const barMs = 300000
    const minMs = 60000
    const hourMs = 3600000
    const initialUsd = 10000
    const fee = 0.001
    const slippage = 0.001
    const stamp = (day,hhmm)=>regularOpen(day)+(minutes(hhmm)-570)*minMs
    const round = (x,d=2)=>x===null||!Number.isFinite(x)?null:Number(x.toFixed(d))
    const et = new Intl.DateTimeFormat('en-GB',{timeZone:'America/New_York',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
    const time = ms => et.format(new Date(ms))
    const barCount = day => (sessionClose(day)-regularOpen(day))/barMs
    const iso = (ms) => new Date(ms).toISOString()
    const currentDay = s => days[s.dayIndex]
    const firstReview = day => stamp(day,'09:00')
    const previousDay = i => days[i-1] ?? baselineDay
    const positive = x => Number.isFinite(x)&&x>0
    const sign = side => side==='long'?1:-1
    const base = live ? {} : Object.fromEntries([...symbols,...indexes.slice(0,3)].map(s=>
        [s,history[s].bars.find(b=>b.date===baselineDay).close]))
    const scaled = (s,p)=>base[s]?p*100/base[s]:p
    const tradeId = i => 'T'+String(i).padStart(3,'0')

    function minutes(s) {
        if(!/^\d\d:\d\d$/.test(s ?? '')) throw new Error('Godzina ma format HH:MM ET.')
        const [h,m] = s.split(':').map(Number)
        assert.ok(h<24&&m<60,'Nieprawidłowa godzina.')
        return h*60+m
    }

    const bars = Object.fromEntries([...symbols,...indexes].map(symbol=>[symbol,Object.fromEntries(days.map(day=>{
        const series=source[symbol]?.byDay?.[day]??[]
        if(!live) {
            assert.equal(series.length,barCount(day),symbol+' '+day)
            assert.ok(series.every((b,i)=>b.at===regularOpen(day)+i*barMs),symbol+' '+day+' grid')
        }
        const result = []
        for (const bar of series) {
            const index=(bar.at-regularOpen(day))/barMs
            if(Number.isInteger(index)&&index>=0&&index<barCount(day)) {
                result[index]={...bar,open:scaled(symbol,bar.open),high:scaled(symbol,bar.high),
                    low:scaled(symbol,bar.low),close:scaled(symbol,bar.close)}
            }
        }
        return [day,result]
    }))]))

    function newState() {
        return {dayIndex:0, cursor:firstReview(days[0]), seen:0, decisionCount:0, reported:0, idCounter:0,
            finished:false, reviewReason:['start sesji'], orders:[], events:[], daily:[], log:[],
            realized:0, peak:initialUsd, maxDrawdown:0}
    }

    function closedBars(s, symbol) {return bars[symbol][currentDay(s)].slice(0,s.seen).filter(Boolean)}
    function prior(s,symbol) {
        return (history[symbol]?.bars??[]).filter(b=>b.date<=previousDay(s.dayIndex))
    }
    function mark(s,symbol) {return closedBars(s,symbol).at(-1)?.close ?? scaled(symbol,prior(s,symbol).at(-1)?.close)}
    function returnUsd(o,price,day) {
        const borrow = o.side==='short'?o.budgetUsd*borrowFraction(o.entry.day,day):0
        return sign(o.side)*o.entry.shares*(fillPrice(price,o.side,'exit',fee)-o.entry.cost+o.dividends)-borrow
    }
    function account(s) {
        const active=s.orders.filter(o=>o.status==='pending'||o.status==='open')
        const markToMarket=active.filter(o=>o.status==='open').reduce((n,o)=>n+returnUsd(o,mark(s,o.symbol),currentDay(s)),0)
        const equity=initialUsd+s.realized+markToMarket
        const reserved=active.reduce((n,o)=>n+o.budgetUsd,0)
        return {equity,realized:s.realized,markToMarket,reserved,free:Math.max(0,Math.min(initialUsd+s.realized,equity)-reserved)}
    }
    function event(s,kind,at,o,fields={}) {
        s.events.push({kind,at:iso(at),et:time(at),day:currentDay(s),order:o?.orderId,id:o?.id,side:o?.side,...fields})
    }
    function expire(s,o,at,why) {
        o.status='expired'
        o.expiry={at:iso(at),reason:why}
        event(s,'expire',at,o,{reason:why})
    }
    function exit(s,o,b,timing,price,reason,seenAt) {
        const slipped=reason==='stop-loss'?price*(1-sign(o.side)*slippage):price
        const pnl=returnUsd(o,slipped,currentDay(s))
        o.status='closed'
        o.exit={day:currentDay(s),bar:iso(b.at),knownAt:iso(seenAt),timing,price:slipped,reason,pnl}
        s.realized+=pnl
        event(s,'exit',seenAt,o,{bar:time(b.at),timing,price:round(slipped),reason,pnl:round(pnl)})
    }
    function protective(s,o,b,intrabar,seenAt) {
        const downside=o.side==='long'?b.low:b.high
        const upside=o.side==='long'?b.high:b.low
        const loss=p=>o.stopLoss!==null&&sign(o.side)*(p-o.stopLoss)<=0
        const win=p=>o.takeProfit!==null&&sign(o.side)*(p-o.takeProfit)>=0
        if(!intrabar&&loss(b.open)) return exit(s,o,b,'open',b.open,'stop-loss',seenAt)
        if(!intrabar&&win(b.open)) return exit(s,o,b,'open',b.open,'take-profit',seenAt)
        if(loss(downside)) return exit(s,o,b,'intrabar',o.stopLoss,'stop-loss',seenAt)
        if(!intrabar&&win(upside)) return exit(s,o,b,'intrabar',o.takeProfit,'take-profit',seenAt)
        if (seenAt===sessionClose(currentDay(s)) && o.holdSessions!==null &&
            s.dayIndex-o.entry.dayIndex+1>=o.holdSessions) return exit(s,o,b,'close',b.close,'hold-sessions',seenAt)
    }
    function entryPrice(o,b) {
        const e=o.terms
        if(e.type==='market'||e.type==='open') {
            if ((e.minPrice!==undefined&&b.open<e.minPrice)||(e.maxPrice!==undefined&&b.open>e.maxPrice)) return null
            return {price:b.open,timing:'open'}
        }
        const falls=(o.side==='long')===(e.type==='limit')
        const hit=p=>falls?p<=e.price:p>=e.price
        if(hit(b.open)) return {price:b.open,timing:'open'}
        return hit(falls?b.low:b.high)?{price:e.price,timing:'intrabar'}:null
    }
    function fill(s,o,b,price,timing,seenAt) {
        const cost=fillPrice(price,o.side,'entry',fee)
        const shares=o.budgetUsd/(o.side==='long'?cost:price)
        o.entry={day:currentDay(s),dayIndex:s.dayIndex,bar:iso(b.at),knownAt:iso(seenAt),timing,price,cost,shares}
        o.status='open'
        o.dividends=0
        event(s,'fill',seenAt,o,{bar:time(b.at),timing,price:round(price),budgetUsd:o.budgetUsd})
        protective(s,o,b,timing==='intrabar',seenAt)
    }
    function processBar(s,index) {
        const day=currentDay(s)
        const seenAt=regularOpen(day)+(index+1)*barMs
        s.cursor=seenAt
        s.seen=index+1
        for(const o of s.orders.filter(o=>o.status==='pending'||o.status==='open')) {
            const b=bars[o.symbol][day][index]
            assert.ok(b,o.symbol+' · brak świecy do rozliczenia')
            if(o.status==='open') {
                if(index===0&&o.entry.day!==day) {
                    o.dividends+=(history[o.symbol]?.dividends??[]).filter(d=>d.date===day)
                        .reduce((sum,d)=>sum+scaled(o.symbol,d.amount),0)
                }
                if(o.closeQueued||(o.exitAt&&b.at>=o.exitAt)) exit(s,o,b,'open',b.open,'model-close',seenAt)
                else protective(s,o,b,false,seenAt)
            } else if(o.exitAt&&b.at>=o.exitAt) {
                expire(s,o,b.at,'minęła zaplanowana godzina wyjścia')
            } else if(b.at>=o.effectiveAt&&b.at<o.expiresAt&&(o.terms.type!=='open'||index===0)) {
                if(live&&(o.terms.type==='limit'||o.terms.type==='stop')) {
                    o.entryReview??={from:iso(b.at),firstOpen:b.open}
                    Object.assign(o.entryReview,{knownAt:iso(seenAt),lastClose:b.close})
                }
                const e=entryPrice(o,b)
                if(e) fill(s,o,b,e.price,e.timing,seenAt)
                else if(o.terms.type==='market'||o.terms.type==='open') expire(s,o,seenAt,'otwarcie poza zakresem zlecenia')
            }
            if(o.status==='pending'&&seenAt>=o.expiresAt) expire(s,o,seenAt,'koniec ważności')
        }
        const {equity}=account(s)
        s.peak=Math.max(s.peak,equity)
        s.maxDrawdown=Math.max(s.maxDrawdown,(s.peak-equity)/s.peak)
        if (seenAt===sessionClose(day)) s.daily.push({day,at:iso(seenAt),...account(s)})
    }
    function advance(s,next,wake) {
        const day=currentDay(s)
        const open=regularOpen(day), close=sessionClose(day)
        const until=next==='next' ? close : stamp(day,next)
        const oldCursor=s.cursor
        let upcoming = wake.includes('news') ? news.find(n=>Date.parse(n.at)>oldCursor&&Date.parse(n.at)<=until) : null
        const newsAt = upcoming ? Math.ceil(Date.parse(upcoming.at)/barMs)*barMs : Infinity
        for(let i=s.seen;i<barCount(day) && open+(i+1)*barMs<=until;i++) {
            const barEnd=open+(i+1)*barMs
            if(newsAt<barEnd) {
                s.cursor=newsAt
                s.reviewReason=['news '+upcoming.id]
                return
            }
            const before=s.events.length
            processBar(s,i)
            const triggers=s.events.slice(before).filter(e=>wake.includes(e.kind)).map(e=>e.kind+' '+e.id)
            if(newsAt===barEnd) triggers.push('news '+upcoming.id)
            if(triggers.length&&barEnd<close) {
                s.reviewReason=[...new Set(triggers)]
                return
            }
        }
        if(newsAt<=until&&newsAt<close) {
            s.cursor=newsAt
            s.reviewReason=['news '+upcoming.id]
        } else if(next!=='next') {
            s.cursor=until
            s.reviewReason=['godzina wybrana przez model']
        } else if(s.dayIndex+1<days.length) {
            s.dayIndex++
            s.cursor=firstReview(currentDay(s))
            s.seen=0
            s.reviewReason=['kolejna sesja']
        } else {
            s.finished=true
            s.cursor=close
            s.reviewReason=['koniec okresu']
        }
    }
    function getFunding(symbol, cutoff) {
        const seen=(funding[symbol]??[]).filter(x=>x.at<=cutoff).slice(-360)
        if(seen.length<360||(live&&cutoff-seen.at(-1).at>2*hourMs)||seen.some((x,i)=>i&&Math.abs(x.at-seen[i-1].at-hourMs)>30000)) return null
        const rates=Array.from({length:15},(_,i)=>seen.slice(i*24,i*24+24).reduce((n,x)=>n+x.rate,0))
        const actual=rates.pop()
        const mean=rates.reduce((n,x)=>n+x,0)/rates.length
        const sd=Math.sqrt(rates.reduce((n,x)=>n+(x-mean)**2,0)/(rates.length-1))
        return {at:iso(seen.at(-1).at),ratePct:round(actual*100,5),z:sd?round((actual-mean)/sd):null}
    }
    function dailyMetrics(rows) {
        if(rows.length<21) return null
        const a=indicators(rows), b=rows.at(-6)
        return {dayPct:round(a.day*100),r5Pct:round((a.close/b.close-1)*100),r20Pct:round(a.month*100),
            rsi:round(a.rsi,1),volRatio:round(a.volumeRatio,1)}
    }
    function relativeVolume(s,symbol,series) {
        const day=currentDay(s)
        const slots=series.flatMap(bar=>positive(bar.volume)?[(bar.at-regularOpen(day))/barMs]:[])
        if(!slots.length) return null
        const volume=series.reduce((sum,bar)=>sum+(positive(bar.volume)?bar.volume:0),0)
        const archived=context.volume?.[symbol]?.byDay??{}
        const inReplay=Object.fromEntries(days.slice(Math.max(0,s.dayIndex-10),s.dayIndex).map(d=>[d,bars[symbol][d].map(b=>b?.volume)]))
        const splits=Object.values(source[symbol]?.splits??{})
        const reference=Object.entries({...archived,...inReplay})
            .filter(([date,rows])=>date<day&&slots.every(i=>positive(rows[i]))).sort(([a],[b])=>a.localeCompare(b)).slice(-10)
            .map(([date,rows])=>{
                const factor=splits.filter(x=>{const d=iso(x.date*1000).slice(0,10);return date<d&&d<=day})
                    .reduce((n,x)=>n*x.numerator/x.denominator,1)
                return slots.reduce((sum,i)=>sum+rows[i],0)*factor
            })
        const mean=reference.reduce((sum,x)=>sum+x,0)/reference.length
        return {shares:volume,validBars:slots.length,priorSessions:reference.length,
            ratio:reference.length>=3&&mean>0?round(volume/mean):null}
    }
    function sentimentAt(s) {
        const f=history['Fear & Greed']
        const latest=f?.series?.filter(([date])=>date<=previousDay(s.dayIndex)).at(-1)
        return latest ? {date:latest[0],value:latest[1],source:f.source} : null
    }
    function liveEarnings(s) {
        const value=context.earningsCalendar
        return live&&value&&Date.parse(value.observedAt)<=s.cursor?value:null
    }
    function minuteReaction(s,published,symbol,benchmark) {
        const day=nyDate.format(new Date(published))
        const open=regularOpen(day), close=sessionClose(day)
        if(published<open+barMs||published>=close) return null
        const reference=Math.floor(published/barMs)*barMs
        const following=Math.ceil(published/barMs)*barMs
        const endOfBar=(ticker,end)=>source[ticker]?.byDay?.[day]?.find(row=>row.at+barMs===end)?.close
        const stockBase=endOfBar(symbol,reference), marketBase=endOfBar(benchmark,reference)
        if(!positive(stockBase)||!positive(marketBase)) return null
        const windows=[5,30,60].flatMap(minutes=>{
            const end=following+minutes*minMs
            if(end>close||end>s.cursor) return []
            const stock=endOfBar(symbol,end), market=endOfBar(benchmark,end)
            if(!positive(stock)||!positive(market)) return []
            const change=(stock/stockBase-1)*100, context=(market/marketBase-1)*100
            return [{minutes,at:iso(end),pct:round(change),vsBenchmarkPp:round(change-context)}]
        })
        return windows.length?{baseAt:iso(reference),benchmark,windows}:null
    }
    function newsReaction(s,row,id) {
        const symbol=codes[id]
        if(!symbol||!history[symbol]?.bars) return null
        const published=Date.parse(row.at)
        const benchmark=live?reactionBenchmark(symbol):'SMH'
        const intraday=live?minuteReaction(s,published,symbol,benchmark):null
        const session=currentDay(s)
        const route=(history[symbol]?.bars??[]).filter(b=>b.date<=session&&regularOpen(b.date)>=published)
        const marks=route.flatMap(b=>{
            if(b.date===session) {
                const own=closedBars(s,symbol), market=closedBars(s,benchmark)
                return own.length&&market.length?[{d:b.date,open:own[0].open,end:own.at(-1).close,
                    marketOpen:market[0].open,marketEnd:market.at(-1).close,complete:s.cursor>=sessionClose(session)}]:[]
            }
            const market=history[benchmark]?.bars?.find(x=>x.date===b.date)
            return market?[{d:b.date,open:scaled(symbol,b.open),end:scaled(symbol,b.close),
                marketOpen:scaled(benchmark,market.open),marketEnd:scaled(benchmark,market.close),complete:true}]:[]
        })
        if(!marks.length) return intraday?{benchmark,intraday,latest:null,completed:[]}:null
        const first=marks[0]
        const measure=end=>{
            const r=(end.end/first.open-1)*100,smh=(end.marketEnd/first.marketOpen-1)*100
            return {date:end.d,pct:round(r),[live?'vsBenchmarkPp':'vsSmhPp']:round(r-smh)}
        }
        return {...(live?{benchmark,intraday}:{}),since:first.d,latest:measure(marks.at(-1)),completed:[1,3,5].filter(n=>marks[n-1]?.complete)
            .map(n=>({sessions:n,...measure(marks[n-1])}))}
    }
    function visibleNews(s) {
        return news.filter(n=>Date.parse(n.at)<=s.cursor&&(!live||Date.parse(n.accessibleAt??n.at)<=s.cursor)).map(row=>({
            ...row,reactions:Object.fromEntries(row.ids.map(id=>[id,newsReaction(s,row,id)]).filter(([,x])=>x))
        }))
    }
    function candleHistory(s,symbol) {
        return closedBars(s,symbol).slice(-12).map(b=>[time(b.at),...[b.open,b.high,b.low,b.close].map(x=>round(x)),b.volume])
    }
    function researchPacket(s,id) {
        assert.ok(codes[id]&&!s.finished,'Spółka spoza powtórki albo zakończona sesja historyczna.')
        const context=packet(s)
        const matched=context.news.filter(row=>!row.ids.length||row.ids.includes(id))
        const news=live?[...matched.filter(row=>row.ids.includes(id)).slice(-12),...matched.filter(row=>!row.ids.length).slice(-6)]:matched
        const details={id,at:context.at,et:context.et,stock:context.stocks.find(row=>row.id===id),
            market:context.market,korea:context.korea,fear:context.fear,
            news,...(live?{earnings:context.earnings?.events.filter(row=>row.symbol===id||row.symbol==='Rynek')??[]}:{}),
            candles:candleHistory(s,codes[id]),
            missing:context.missing
        }
        const key=createHash('sha256').update(JSON.stringify(details)).digest('hex')
        return {key,...details}
    }
    function researchSources(data) {
        const {stock,news:items}=data
        return ['price','indices','volatility','korea',...(stock.now?.volume?['volume']:[]),
            ...(data.fear?['fear']:[]),...(data.earnings?.length?['earnings']:[]),...(stock.funding?['funding']:[]),...items.map(row=>row.id)]
    }
    function validateResearch(s,reviews,extraEvidence) {
        assert.ok(Array.isArray(reviews),'research ma być listą wyników')
        for(const review of reviews) {
            const {id,key,analyst,reasoningEffort,assessment,question,sourceIds,used}=review
            const data=researchPacket(s,id)
            assert.equal(key,data.key,'Wynik researchu musi odpowiadać bieżącemu pakietowi.')
            assert.ok(typeof analyst==='string'&&analyst.trim()&&typeof assessment==='string'&&assessment.trim()&&
                typeof question==='string'&&question.trim()&&typeof used==='boolean','Podaj model, pytanie, wynik i czy wpłynął na decyzję.')
            if (/\bluna\b/iu.test(analyst)) assert.equal(reasoningEffort,'max','GPT-6 Luna wymaga reasoningEffort: max.')
            assert.ok(Array.isArray(sourceIds)&&sourceIds.length&&sourceIds.every(ref=>researchSources(data).includes(ref)||extraEvidence.includes(ref)),
                'Źródło wyniku researchu jest niedostępne w chwili decyzji.')
        }
    }
    function intradayMetrics(s,symbol) {
        const series=closedBars(s,symbol)
        if(!series.length) return null
        const last=series.at(-1), first=series[0]
        const history15=series.at(-4)
        const ref=indexes.includes(symbol)&&symbol.startsWith('^') ? (history[symbol.slice(1)]?.series?.filter(([d])=>d<=previousDay(s.dayIndex)).at(-1)?.[1]??null) : scaled(symbol,prior(s,symbol).at(-1)?.close)
        return {at:iso(last.at+barMs),last:round(last.close),movePct:round((last.close/ref-1)*100),
            last15Pct:history15?round((last.close/history15.close-1)*100):null,
            open:round(first.open),low:round(Math.min(...series.map(b=>b.low))),high:round(Math.max(...series.map(b=>b.high))),
            lastBar:[last.open,last.high,last.low,last.close].map(p=>round(p)),volume:relativeVolume(s,symbol,series)}
    }
    function packet(s) {
        if(s.finished) return {finished:true,account:account(s),daily:s.daily,events:s.events.slice(s.reported)}
        const day=currentDay(s)
        return {session:s.dayIndex+1,at:iso(s.cursor),et:time(s.cursor),seenBars:s.seen,reason:s.reviewReason,
            account: Object.fromEntries(Object.entries(account(s)).map(([k,x])=>[k,round(x)])),
            fear:sentimentAt(s),
            ...(live?{earnings:liveEarnings(s)}:{}),
            missing:['Liczba portfeli na dźwigni', 'Pełny feed opcji, X, YouTube i Polymarket', 'Migawka konsensusu sprzed wydarzenia'],
            market:Object.fromEntries(indexes.map(symbol=>{
                const isVol=symbol.startsWith('^')
                const prev=isVol?(history[symbol.slice(1)]?.series?.filter(([d])=>d<=previousDay(s.dayIndex)).at(-1)?.[1]??null):dailyMetrics(prior(s,symbol))
                return [symbol,{prev,current:intradayMetrics(s,symbol)}]
            })),
            korea:Object.fromEntries(['^KS11','005930.KS','000660.KS'].map((symbol,i)=>[
                ['KOSPI','pamięć 1','pamięć 2'][i], dailyMetrics((history[symbol]?.bars??[]).filter(b=>b.date<=day))])),
            stocks:Object.entries(codes).map(([id,symbol],i)=>{
                const rows=prior(s,symbol)
                const recent=rows.slice(-15)
                const atr=recent.slice(1).reduce((n,b,j)=>n+Math.max(b.high-b.low,Math.abs(b.high-recent[j].close),Math.abs(b.low-recent[j].close)),0)/14
                const b=rows.at(-1)
                return {id,sector:sectors[i],prior:b?[b.close,b.low,b.high].map(p=>round(scaled(symbol,p))):null,
                    daily:dailyMetrics(rows),atr14:round(scaled(symbol,atr)),now:intradayMetrics(s,symbol),funding:getFunding(symbol,s.cursor)}
            }),
            active:s.orders.filter(o=>o.status==='open'||o.status==='pending').map(o=>({
                order:o.orderId,id:o.id,side:o.side,state:o.status,budgetUsd:o.budgetUsd,terms:o.terms,
                expires:o.status==='pending'?o.expiresAt===sessionClose(day)?'16:00':iso(o.expiresAt):undefined,forecast:o.forecast,
                entry:o.entry?{price:round(o.entry.price),knownAt:o.entry.knownAt}:undefined,
                stopLoss:o.stopLoss,takeProfit:o.takeProfit,holdSessions:o.holdSessions,exitAt:o.exitAt?time(o.exitAt):null,closeQueued:o.closeQueued
            })),
            sinceLast:s.events.slice(s.reported),
            news:visibleNews(s),
            latestDaily:s.daily.at(-1),
        }
    }
    function brief(s) {
        const p=packet(s)
        if(p.finished) return console.log(JSON.stringify(p))
        console.log('Sesja '+p.session+' '+p.et+' ET. '+p.seenBars+' zamkniętych świec. '+p.reason.join(', '))
        console.log('Portfel '+JSON.stringify(p.account))
        for(const [key,v] of Object.entries(p.market)) {
            const hist=typeof v.prev==='number'?String(v.prev):[v.prev.dayPct,v.prev.r5Pct,v.prev.r20Pct].join('/')+' RSI '+v.prev.rsi
            const now=v.current?' teraz '+v.current.last+' / '+v.current.movePct+'% (15m '+(v.current.last15Pct??'—')+'%)':''
            console.log(key+' poprzednia sesja '+hist+now)
        }
        if(p.fear) console.log('Fear & Greed '+p.fear.value+'/100 z '+p.fear.date)
        console.log('Korea teraz: '+Object.entries(p.korea).map(([k,v])=>k+' '+[v.dayPct,v.r5Pct,v.r20Pct].join('/')).join('; '))
        console.log('kod branża | poprzednie C/L/H i stopy 1/5/20% RSI wol. wzgl. ATR14 | teraz O/L/H/C dzień% i 15m% RVOL | funding 24h%/z')
        for(const row of p.stocks) {
            const d=row.daily
            const now=row.now
            console.log(row.id+' '+row.sector+' | '+row.prior.join('/')+' '+[d.dayPct,d.r5Pct,d.r20Pct].join('/')+' '+d.rsi+' '+d.volRatio+' '+row.atr14+
                ' | '+(now?[now.open,now.low,now.high,now.last].join('/')+' '+now.movePct+' '+(now.last15Pct??'—')+' '+(now.volume?.ratio!==null&&now.volume?.ratio!==undefined?now.volume.ratio+'×/'+now.volume.priorSessions+' ses.':'—'):'—')+
                ' | '+(row.funding?row.funding.ratePct+'/'+row.funding.z:'—'))
        }
        console.log('Aktywne '+JSON.stringify(p.active))
        console.log('Od ostatniej kontroli '+JSON.stringify(p.sinceLast))
        if(p.latestDaily) console.log('Ostatnia rozliczona sesja '+p.latestDaily.day+', equity '+round(p.latestDaily.equity))
        const since=s.log.at(-1)?.cursor ?? -Infinity
        for(const n of p.news.filter(n=>p.seenBars===0||Date.parse(n.at)>since)) {
            console.log(n.id+' '+n.kind+' · '+n.text)
        }
        const reactions=p.news.flatMap(n=>Object.entries(n.reactions).filter(([,x])=>x.latest.date===currentDay(s))
            .map(([id,x])=>n.id+'/'+id+' '+x.latest.pct+'%, względem SMH '+x.latest.vsSmhPp+' pp'))
        if(reactions.length) console.log('Reakcja cenowa od pierwszego regularnego otwarcia po publikacji: '+reactions.join(' | '))
        console.log('Braki archiwum: '+p.missing.join(', '))
    }

    function validateProtection(o,ref) {
        assert.ok(o.stopLoss===null||(positive(o.stopLoss)&&sign(o.side)*(ref-o.stopLoss)>0),
            o.id+' stop po niewłaściwej stronie ceny '+round(ref))
        assert.ok(o.takeProfit===null||(positive(o.takeProfit)&&sign(o.side)*(o.takeProfit-ref)>0),
            o.id+' cel po niewłaściwej stronie ceny '+round(ref))
        assert.ok(o.holdSessions===null||Number.isInteger(o.holdSessions)&&o.holdSessions>0,o.id+' nieprawidłowy holdSessions')
    }
    function setExitTime(s,input) {
        if(input===null) return null
        assert.ok(minutes(input)%5===0,'exitAt musi przypadać co 5 min')
        const at=stamp(currentDay(s),input)
        assert.ok(at>=regularOpen(currentDay(s))&&at>=s.cursor&&at<sessionClose(currentDay(s)),'exitAt wymaga pozostałej świecy')
        return at
    }
    function setEntry(s,o,a) {
        const nextTerms=a.entry ?? o.terms
        assert.ok(['open','market','limit','stop'].includes(nextTerms?.type),o.id+' typ zlecenia')
        if(nextTerms.type==='limit'||nextTerms.type==='stop') {
            assert.ok(positive(nextTerms.price)&&nextTerms.minPrice===undefined&&nextTerms.maxPrice===undefined,o.id+' podaj tylko price')
        } else {
            for(const k of ['minPrice','maxPrice']) if(nextTerms[k]!==undefined) assert.ok(positive(nextTerms[k]),o.id+' cena graniczna')
            assert.ok((nextTerms.minPrice??0)<=(nextTerms.maxPrice??Infinity),o.id+' zakres wejścia')
        }
        const day=currentDay(s)
        const goodFor=a.waitSessions??o.waitSessions??1
        assert.ok(Number.isInteger(goodFor)&&goodFor>=1&&goodFor<=5,'waitSessions od 1 do 5')
        let expiryDay=days[Math.min(s.dayIndex+goodFor-1,days.length-1)]
        if(expiryDay===day&&s.cursor>=sessionClose(day)&&s.dayIndex+1<days.length) expiryDay=days[s.dayIndex+1]
        const keepExpiry=o.expiresAt&&!Object.hasOwn(a,'expiresAt')&&!Object.hasOwn(a,'waitSessions')
        const expiresAt=keepExpiry?o.expiresAt:(a.expiresAt&&a.expiresAt!=='close')?stamp(day,a.expiresAt):sessionClose(expiryDay)
        const activeAt=Math.max(s.cursor,regularOpen(day))
        assert.ok(expiresAt>activeAt&&(!a.expiresAt||a.expiresAt==='close'||minutes(a.expiresAt)%5===0),o.id+' termin ważności w przyszłości')
        if(nextTerms.type==='open'&&s.cursor>regularOpen(day)) {
            assert.ok(s.dayIndex+1<days.length&&expiresAt>regularOpen(days[s.dayIndex+1]),o.id+' po otwarciu użyj market albo ważność kolejnej sesji')
        }
        if(live&&(!keepExpiry||a.entry)) delete o.entryReview
        o.waitSessions=goodFor
        o.effectiveAt=activeAt
        o.expiresAt=expiresAt
        o.terms=structuredClone(nextTerms)
    }
    // Prognoza wejścia: pWin (0–1), expectedPct (netto, % kwoty pozycji) i invalidation (do 160 znaków).
    // Wymagana, gdy silnik pracuje na żywo (requireForecast) albo wywołanie poda forecast:'required';
    // zapisane starsze decyzje odtwarza się bez niej, ale podane wartości zawsze są sprawdzane.
    function forecastOf(a,required) {
        const {pWin,expectedPct,invalidation}=a
        const has=[pWin,expectedPct,invalidation].some(x=>x!==undefined)
        assert.ok(!required||(pWin!==undefined&&expectedPct!==undefined&&invalidation!==undefined),
            a.id+' · wejście wymaga prognozy: pWin, expectedPct i invalidation')
        assert.ok(pWin===undefined||(Number.isFinite(pWin)&&pWin>=0&&pWin<=1),a.id+' · pWin musi być liczbą od 0 do 1')
        assert.ok(expectedPct===undefined||(Number.isFinite(expectedPct)&&Math.abs(expectedPct)<=100),
            a.id+' · expectedPct musi być liczbą od −100 do 100 (% kwoty pozycji)')
        assert.ok(invalidation===undefined||(typeof invalidation==='string'&&invalidation.trim()&&invalidation.length<=160),
            a.id+' · invalidation to niepusty tekst do 160 znaków')
        return has?{pWin,expectedPct,invalidation:invalidation?.trim()}:undefined
    }
    function validatePassed(list) {
        if(list==null) return
        assert.ok(Array.isArray(list)&&list.length<=6,'passed: lista najwyżej 6 pozycji')
        const keys=new Set()
        for(const p of list) {
            assert.ok(p&&typeof p==='object'&&Object.hasOwn(codes,p.id),'passed: nieznany ticker')
            assert.ok(['long','short'].includes(p.side),p.id+' · passed: side to long albo short')
            assert.ok(Number.isFinite(p.pWin)&&p.pWin>=0&&p.pWin<=1,p.id+' · passed: pWin od 0 do 1')
            assert.ok(typeof p.reason==='string'&&p.reason.trim()&&p.reason.length<=120,p.id+' · passed: reason to tekst do 120 znaków')
            assert.ok(!keys.has(p.id+p.side),p.id+' · passed: ten kierunek jest już na liście')
            keys.add(p.id+p.side)
        }
    }
    function updatedWin(a) {
        if(a.pWin===undefined) return undefined
        assert.ok(Number.isFinite(a.pWin)&&a.pWin>=0&&a.pWin<=1,a.id+' · pWin musi być liczbą od 0 do 1')
        return a.pWin
    }
    function evidenceIds(s,visible) {
        const headlines=visible??news.filter(row=>Date.parse(row.at)<=s.cursor&&(!live||Date.parse(row.accessibleAt??row.at)<=s.cursor))
        return ['price','indices','volatility','korea',...(sentimentAt(s)?['fear']:[]),...(s.seen?['volume']:[]),
            ...(liveEarnings(s)?.events.length?['earnings']:[]),...(symbols.some(symbol=>getFunding(symbol,s.cursor))?['funding']:[]),
            ...headlines.map(row=>row.id)]
    }
    function apply(s,decision,{extraEvidence=[],forecast}={}) {
        assert.ok(!s.finished, 'Powtórka jest zakończona')
        const { next, wake=[], actions, notes, mode: stance, pending }=decision
        assert.ok(!stance||['trade','watch','done'].includes(stance),'mode: trade, watch albo done')
        assert.ok(!pending||stance==='done'&&['keep','cancel'].includes(pending),'pending: keep lub cancel przy mode done')
        assert.ok(typeof notes==='string'&&notes.trim(),'Podaj uzasadnienie notes')
        if(decision.research!==undefined) validateResearch(s,decision.research,extraEvidence)
        if(decision.evidence!==undefined) {
            const refs=[...evidenceIds(s),...extraEvidence]
            assert.ok(Array.isArray(decision.evidence)&&decision.evidence.every(e=>refs.includes(e)),
                'Lista evidence zawiera źródło dostępne dopiero później lub spoza pakietu.')
        }
        if (next!=='next') {
            const clock=minutes(next)
            assert.ok(clock%5===0&&stamp(currentDay(s),next)<=sessionClose(currentDay(s))&&stamp(currentDay(s),next)>=s.cursor+barMs,'Następna kontrola musi być kolejną granicą 5 min do 16:00 albo next')
        }
        assert.ok(Array.isArray(wake)&&wake.every(w=>['fill','exit','expire','news'].includes(w)),'wake obsługuje fill, exit, expire, news')
        assert.ok(Array.isArray(actions)&&new Set(actions.map(x=>x.id)).size===actions.length,'Jedna akcja na spółkę przy kontroli')
        if(stance==='watch') assert.ok(!actions.length,'Przy zmianie zleceń wybierz tryb trade.')
        if(stance==='done') assert.ok(next==='next'&&!wake.length&&actions.every(action=>!['long','short'].includes(action.action)),
            'Po zakończeniu dnia możesz zarządzić istniejącymi pozycjami, a kolejna kontrola nastąpi rano.')
        validatePassed(decision.passed)
        const copy=structuredClone(s)
        for(const a of actions) {
            const symbol=codes[a.id]
            assert.ok(symbol&&typeof a.reason==='string'&&a.reason.trim(),'Nieznany kod spółki lub brak reason')
            assert.ok(!a.newsIds||a.newsIds.every(id=>news.some(n=>n.id===id&&Date.parse(n.at)<=s.cursor&&(!live||Date.parse(n.accessibleAt??n.at)<=s.cursor))),'News spoza czasu decyzji')
            const o=copy.orders.find(o=>o.id===a.id&&['pending','open'].includes(o.status))
            const visibility=mark(copy,symbol)
            assert.ok(positive(visibility),symbol+' · brak ceny do decyzji')
            if(a.action==='long'||a.action==='short') {
                const prognosis=forecastOf(a,forecast?forecast==='required':requireForecast)
                if (live) {
                if (s.cursor>regularOpen(currentDay(s))) {
                    const latest=closedBars(s,symbol).at(-1)
                    assert.ok(latest&&s.cursor-(latest.at+barMs)<=3*barMs,symbol+' · brak aktualnej świecy do nowego wejścia')
                } else {
                    assert.equal(prior(s,symbol).at(-1)?.date,previousDay(s.dayIndex),symbol+' · brak poprzedniego zamknięcia')
                }
            }
                if(o&&o.status==='pending'&&a.replace) {
                    o.status='cancelled'
                    event(copy,'cancel',s.cursor,o,{reason:a.reason})
                } else assert.ok(!o,a.id+' ma aktywną pozycję/zlecenie')
                assert.ok(positive(a.budgetUsd)&&a.budgetUsd<=account(copy).free+0.005,a.id+' nieprawidłowy budżet')
                const order={orderId:tradeId(++copy.idCounter),id:a.id,symbol,side:a.action,status:'pending',
                    budgetUsd:a.budgetUsd,createdAt:iso(s.cursor),stopLoss:a.stopLoss??null,takeProfit:a.takeProfit??null,
                    holdSessions:a.holdSessions??null,exitAt:Object.hasOwn(a,'exitAt')?setExitTime(copy,a.exitAt):null,
                    ...(prognosis?{forecast:prognosis}:{})}
                setEntry(copy,order,a)
                validateProtection(order,order.terms.price??visibility)
                copy.orders.push(order)
                event(copy,'submit',s.cursor,order,{reason:a.reason,...(prognosis?{pWin:prognosis.pWin,expectedPct:prognosis.expectedPct}:{})})
            } else if(a.action==='cancel'&&o?.status==='pending') {
                o.status='cancelled'
                event(copy,'cancel',s.cursor,o,{reason:a.reason})
            } else if(a.action==='close'&&o?.status==='open') {
                const win=updatedWin(a)
                if(win!==undefined) (o.forecastUpdates??=[]).push({at:iso(s.cursor),pWin:win})
                o.closeQueued=true
                event(copy,'close-request',s.cursor,o,{reason:a.reason,...(win!==undefined?{pWin:win}:{})})
            } else if(a.action==='update'&&o) {
                const previous={terms:o.terms,stopLoss:o.stopLoss,takeProfit:o.takeProfit,holdSessions:o.holdSessions,budgetUsd:o.budgetUsd}
                const win=updatedWin(a)
                if(win!==undefined) (o.forecastUpdates??=[]).push({at:iso(s.cursor),pWin:win})
                if(o.status==='pending') {
                    if(a.budgetUsd!==undefined) {
                        assert.ok(positive(a.budgetUsd)&&a.budgetUsd<=account(copy).free+o.budgetUsd+0.005,a.id+' nieprawidłowy budżet')
                        o.budgetUsd=a.budgetUsd
                    }
                    if(Object.hasOwn(a,'entry')||Object.hasOwn(a,'expiresAt')||Object.hasOwn(a,'waitSessions')) setEntry(copy,o,a)
                } else assert.ok(!a.entry&&a.budgetUsd===undefined,a.id+' wejście już rozliczone')
                for(const key of ['stopLoss','takeProfit','holdSessions']) if(Object.hasOwn(a,key)) o[key]=a[key]
                if(Object.hasOwn(a,'exitAt')) o.exitAt=setExitTime(copy,a.exitAt)
                validateProtection(o,o.status==='pending'?(o.terms.price??visibility):visibility)
                event(copy,'update',s.cursor,o,{reason:a.reason,previous,...(win!==undefined?{pWin:win}:{})})
            } else throw new Error(a.id+' niezgodna akcja lub status')
        }
        if(stance==='done') {
            const waiting=copy.orders.filter(order=>order.status==='pending')
            assert.ok(!waiting.length||pending,'Wybierz, co ma się stać z oczekującymi zleceniami: pending keep albo cancel.')
            if(pending==='cancel') for(const order of waiting) {
                order.status='cancelled'
                event(copy,'cancel',s.cursor,order,{reason:'Model zakończył dzień i anulował oczekujące zlecenia.'})
            }
        }
        return copy
    }
    return {newState,packet,brief,advance,apply,researchPacket,researchSources,evidenceIds,candleHistory,closedBars,account,processBar,firstReview,currentDay,barCount,mark,news,days,bars,indexes,codes,stamp,time,iso,fee,barMs}
}
