import {existsSync, readFileSync, appendFileSync} from 'node:fs'
import {coverage, universe, dailyBoard} from './usa.mjs'
import {nyDate, isUsSession, regularOpen, regularClose, sessionCutoff} from './sesje.mjs'

const file = new URL('./opcje-usa.jsonl',import.meta.url)
const step=300000
const pos=x=>Number.isFinite(x)&&x>0
const time=ns=>Math.floor(ns/1e6)
const round=n=>+n.toFixed(3)
const isOpen=(at,day=nyDate.format(at))=>isUsSession(day)&&regularOpen(day)<=at&&at<regularClose(day)

// Gamma brutto dla ruchu o 1%. Strona pozycji dealera pozostaje nieznana.
export function gammaMap(rows,spot){
    if(!pos(spot)) return []
    const strikes=new Map()
    for(const row of rows){
        const {strike_price:k,contract_type:type,shares_per_contract:mult}=row.details??{}
        const oi=row.open_interest, gamma=row.greeks?.gamma
        if(!['call','put'].includes(type)||!pos(k)||mult!==100||!Number.isInteger(oi)||!pos(oi)||!pos(gamma)) continue
        const level=strikes.get(k)??{strike:k,call:0,put:0}
        level[type]+=gamma*oi*mult*spot**2*0.01
        strikes.set(k,level)
    }
    return [...strikes.values()].map(({strike,call,put})=>({strike,call:round(call),put:round(put),
        gross:round(call+put),callMinusPut:round(call-put)})).sort((a,b)=>b.gross-a.gross)
}

export function printInfo(trade,quote,receivedAt){
    const at=time(trade.sip_timestamp)
    if(!pos(at)||at>receivedAt||!isOpen(at)||!pos(trade.price)||!pos(trade.size)||!Number.isInteger(trade.size)||trade.correction) return null
    const age=at-time(quote?.sip_timestamp)
    const bid=quote?.bid_price,ask=quote?.ask_price
    let side='?'
    if(age>=0 && age<=1000 && pos(bid)&&ask>bid && trade.price>=bid && trade.price<=ask){
        if(trade.price===ask) side='ask'
        if(trade.price===bid) side='bid'
    }
    return {at,price:trade.price,size:trade.size,premium:round(100*trade.price*trade.size),side}
}

export async function readChain(symbol,key,fetcher=fetch,clock=Date.now){
    if(!universe.includes(symbol)) throw Error('Wybierz spółkę z koszyka USA.')
    if(!key) throw Error('Brak MASSIVE_API_KEY. Nie pobrano notowań.')
    const start=clock(), day=nyDate.format(start)
    if(!isOpen(start)) throw Error('Pobieranie tylko w regularnej sesji USA.')
    async function get(path){
        const url=new URL(path,'https://api.massive.com')
        if(url.origin!=='https://api.massive.com') throw Error('Nieznany dostawca')
        const r=await fetcher(url,{headers:{Authorization:'Bearer '+key},redirect:'error',signal:AbortSignal.timeout(10000)})
        if(!r.ok) throw Error('Massive HTTP '+r.status+' — sprawdź dostęp i limity.')
        const body=await r.json()
        if(!Array.isArray(body.results)) throw Error('Brak danych Massive')
        return body
    }
    const until=new Date(Date.parse(day)+30*86400000).toISOString().slice(0,10)
    let url='/v3/snapshot/options/'+symbol+'?limit=250&expiration_date.gte='+day+'&expiration_date.lte='+until
    const chain=new Map()
    for(let i=0;url&&i<12;i++){
        const page=await get(url)
        for(const row of page.results){
            const d=row.details
            if(d?.shares_per_contract===100 && d.ticker?.startsWith('O:'+symbol)&&/^\d{6}[CP]\d{8}$/.test(d.ticker.slice(2+symbol.length)) && d.expiration_date>=day && d.expiration_date<=until)
                chain.set(d.ticker,row)
        }
        url=page.next_url
    }
    if(!chain.size||url) throw Error('Pusty lub niepełny łańcuch opcji.')
    const rows=[...chain.values()]
    const base=rows.map(r=>r.underlying_asset).filter(r=>pos(r?.price)&&pos(r.last_updated)&&time(r.last_updated)<=clock()).sort((a,b)=>b.last_updated-a.last_updated)[0]
    const levels=gammaMap(rows,base?.price).slice(0,8)
    const byExpiry=Object.entries(Object.groupBy(rows,r=>r.details.expiration_date))
        .sort(([a],[b])=>a.localeCompare(b)).map(([expiry,contracts])=>({
            expiry,levels:gammaMap(contracts,base?.price).slice(0,5)
        }))
    return {start,day,get,base,rows,levels,byExpiry}
}

export async function collect(symbol,key,fetcher=fetch,clock=Date.now){
    const {start,day,get,base,rows,levels,byExpiry}=await readChain(symbol,key,fetcher,clock)
    const active=rows.filter(r=>pos(r.day?.volume)).sort((a,b)=>b.day.volume-a.day.volume).slice(0,5)
    const prints=[]
    let truncated=false, quoteErrors=0
    const from=Math.max(regularOpen(day),start-step)
    for(const {details:d} of active){
        const ticker=encodeURIComponent(d.ticker)
        const page=await get('/v3/trades/'+ticker+'?timestamp.gte='+from+'000000&timestamp.lt='+start+'000000&limit=1000&sort=timestamp&order=desc')
        if(page.next_url) truncated=true
        for(const trade of page.results){
            if(trade.price*trade.size*100<100000||time(trade.sip_timestamp)<from||time(trade.sip_timestamp)>=start) continue
            let quote
            if(prints.length<12) {
                try {
                    const stamp=BigInt(trade.sip_timestamp)-1024n
                    quote=(await get('/v3/quotes/'+ticker+'?timestamp.lt='+stamp+'&limit=1&order=desc&sort=timestamp')).results[0]
                } catch {quoteErrors++}
            }
            const info=printInfo(trade,quote,clock())
            if(info) prints.push({...info,contract:d.ticker,type:d.contract_type,strike:d.strike_price,expiry:d.expiration_date})
        }
    }
    const receivedAt=clock(), spotAt=time(base?.last_updated)
    return {symbol,day,receivedAt,from,to:start,spot:base?.price,spotAt,levels,byExpiry,contracts:rows.length,
        sampled:active.length,truncated,quoteErrors,prints,
        fresh:!!base&&spotAt<=receivedAt&&receivedAt-spotAt<=step&&receivedAt-start<=step&&isOpen(receivedAt,day)}
}

export function snapshots(source=file){
    if(!existsSync(source)) return []
    return readFileSync(source,'utf8').trim().split(/\r?\n/).filter(Boolean).map(s=>JSON.parse(s))
}
export function latest(records,now){
    return Object.values(Object.fromEntries(records.filter(r=>r.receivedAt<=now&&universe.includes(r.symbol))
        .sort((a,b)=>a.receivedAt-b.receivedAt).map(r=>[r.symbol,r]))).map(r=>({...r,
            fresh:r.fresh&&now-r.receivedAt<=step&&now-r.spotAt<=step&&isOpen(now,r.day)}))
}

export function reactions(records,load,now){
    const result=[], seen=new Set()
    for(const r of [...records].sort((a,b)=>a.receivedAt-b.receivedAt)){
        if(!r.fresh||r.receivedAt>now||!r.prints.length||!universe.includes(r.symbol)) continue
        const start=(Math.floor(r.receivedAt/step)+1)*step
        const id=r.symbol+':'+start
        if(seen.has(id)) continue
        seen.add(id)
        const benchmark=coverage[r.symbol][1], data=load(r.day)?.symbols
        const bars=s=>new Map((data?.[s]?.bars??[]).map(b=>[b.at,b]))
        const own=bars(r.symbol), ref=bars(benchmark)
        const excess={}
        for(const minutes of [5,15,30,60]){
            const end=start+minutes*60000
            if(end>now||end>regularClose(r.day)) continue
            const move=map=>{
                for(let t=start;t<end;t+=step) if(!pos(map.get(t)?.close)) return null
                const open=map.get(start)?.open
                return pos(open)?100*(map.get(end-step).close/open-1):null
            }
            const a=move(own),b=move(ref)
            if(a!==null&&b!==null) excess[minutes]=round(a-b)
        }
        result.push({symbol:r.symbol,benchmark,start,excessPp:excess})
    }
    return result
}

export async function usaCommand([mode='stan',symbol],path){
    const now=Date.now()
    if(mode==='pobierz'){
        const snapshot=await collect(symbol?.toUpperCase(),process.env.MASSIVE_API_KEY)
        appendFileSync(file,JSON.stringify(snapshot)+'\n')
        return console.log(JSON.stringify(snapshot,null,2))
    }
    const records=snapshots()
    if(mode==='reakcje') return console.log(JSON.stringify(reactions(records,day=>{
        const f=path('portfel-5m/swiece/'+day+'.json')
        return existsSync(f)?JSON.parse(readFileSync(f,'utf8')):null
    },now),null,2))
    if(!['stan','telegram'].includes(mode)) throw Error('usa stan | pobierz NVDA | reakcje | telegram')
    const market=JSON.parse(readFileSync(path('rynek.json'),'utf8'))
    const board=dailyBoard(market.market,market.cutoff)
    const fresh=board.date===sessionCutoff(new Date(now))
    if(mode==='stan') return console.log(JSON.stringify({board,fresh,options:latest(records,now)},null,2))
    if(!fresh||!board.covered) throw Error('Brak aktualnego zamknięcia USA.')
    const {TELEGRAM_BOT_TOKEN:token,TELEGRAM_CHAT_ID:chat_id}=process.env
    if(!token||!chat_id) throw Error('Brak TELEGRAM_BOT_TOKEN lub TELEGRAM_CHAT_ID.')
    const text=['Symulacja USA · '+board.date,'Powyżej SMH '+board.above+'/'+board.covered,
        ...board.rows.filter(x=>x.relative!==null).map(x=>x.symbol+' vs '+x.benchmark+' '+x.relative+' pp')].join('\n')
    const r=await fetch('https://api.telegram.org/bot'+token+'/sendMessage',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({chat_id,text}),signal:AbortSignal.timeout(10000)}).catch(()=>null)
    if(!r?.ok||!(await r.json()).ok) throw Error('Nie potwierdzono dostarczenia raportu.')
    console.log('Raport wysłany.')
}
