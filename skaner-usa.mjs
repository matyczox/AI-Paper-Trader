// Osobny skaner obserwacyjny. Import nie wykonuje żądań ani nie uruchamia procesu.
import {appendFileSync,writeFileSync,renameSync,openSync,closeSync,unlinkSync} from 'node:fs'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {setTimeout as wait} from 'node:timers/promises'
import {readChain,printInfo} from './opcje-usa.mjs'
import {focus} from './usa.mjs'
import {nyDate,regularOpen,regularClose,isUsSession} from './sesje.mjs'

const file=name=>fileURLToPath(new URL(name,import.meta.url))
const windowMs=300000
export function inSession(t){
    const day=nyDate.format(t)
    return isUsSession(day)&&regularOpen(day)<=t&&t<regularClose(day)
}
export function contractsFor(chain){
    return chain.rows.filter(r=>r.day?.volume>0).sort((a,b)=>b.day.volume-a.day.volume).slice(0,120)
        .map(r=>r.details)
}

export function tape(contracts){
    const known=new Map(contracts.map(d=>[d.ticker,d]))
    const quotes=new Map(),seq=new Map(),trades=[]
    let dropped=0, lastAt=null
    function accept(msg,now){
        const d=known.get(msg.sym)
        if(!d||!Number.isSafeInteger(msg.t)||msg.t>now||now-msg.t>15000||!inSession(msg.t)||!inSession(now)){
            dropped++
            return
        }
        if(msg.ev==='Q'){
            if((quotes.get(msg.sym)?.sip_timestamp??0)<=msg.t*1e6)
                quotes.set(msg.sym,{sip_timestamp:msg.t*1e6,bid_price:msg.bp,ask_price:msg.ap})
            return
        }
        if(msg.ev!=='T'||!Number.isSafeInteger(msg.q)||msg.q<=(seq.get(msg.sym)??-1))return
        seq.set(msg.sym,msg.q)
        lastAt=Math.max(lastAt??0,msg.t)
        const quote=quotes.get(msg.sym)
        const info=printInfo({sip_timestamp:msg.t*1e6,price:msg.p,size:msg.s},
            quote?.sip_timestamp<msg.t*1e6?quote:null,now)
        if(!info||info.premium<100000)return
        const hit={...info,seq:msg.q,contract:msg.sym,type:d.contract_type,strike:d.strike_price,expiry:d.expiration_date,
            conditions:msg.c??[],seenAt:now}
        trades.push(hit)
        return hit
    }
    function drain(now){
        const prints=trades.splice(0).filter(p=>now-p.at<=windowMs)
        const result={prints,dropped,lastAt}
        dropped=0
        return result
    }
    return {accept,drain}
}

export function review(chain,window,now){
    const spotAt=Math.floor(chain.base?.last_updated/1e6)
    const fresh=inSession(now)&&chain.day===nyDate.format(now)&&spotAt<=now&&now-spotAt<=windowMs&&now-chain.start<=windowMs
    const hits=window.prints.filter(t=>t.seenAt<=now&&t.at<=now&&now-t.at<=windowMs)
    const count=new Map()
    for(const t of hits)count.set(t.contract,(count.get(t.contract)??0)+1)
    const repeated=[...count].filter(([,n])=>n>=2).map(([contract,n])=>({contract,n}))
    const status=!fresh?'nieaktualne':window.dropped?'luki':!window.lastAt||now-window.lastAt>windowMs?'brak potwierdzenia':
        repeated.length?'seria transakcji':hits.length?'duża transakcja':'brak dużych transakcji'
    return {status,receivedAt:now,spotAt,spot:chain.base?.price,day:chain.day,levels:chain.levels,byExpiry:chain.byExpiry,
        contracts:chain.rows.length,sampled:contractsFor(chain).length,source:'Massive WS',fresh:fresh&&window.dropped===0&&
        !!window.lastAt&&now-window.lastAt<=windowMs,prints:hits,repeated,dropped:window.dropped,lastAt:window.lastAt,
        premium:hits.reduce((sum,t)=>sum+t.premium,0)}
}

function publish(rows,at){
    const target=file('skaner-panel.js'),tmp=target+'.tmp'
    writeFileSync(tmp,'window.silicaScanner='+JSON.stringify({rows,at}).replaceAll('<','\\u003c')+';\n')
    renameSync(tmp,target)
}
async function scan(symbols,key){
    const day=nyDate.format(Date.now()),end=regularClose(day)
    let failures=0
    const rolling=new Map(), gaps=new Map()
    while(Date.now()<end){
        const chains=new Map(),feeds=new Map(),owners=new Map()
        for(const symbol of symbols){
            if(!inSession(Date.now()))return
            const chain=await readChain(symbol,key)
            const selected=contractsFor(chain)
            if(!selected.length)throw Error('Brak aktywnych kontraktów '+symbol)
            for(const d of selected)owners.set(d.ticker,symbol)
            feeds.set(symbol,tape(selected))
            chains.set(symbol,chain)
        }
        if(!inSession(Date.now()))return
        const start=Date.now(), until=Math.min(start+240000,end)
        let ready=false,denied=false
        const socket=new WebSocket('wss://socket.massive.com/options')
        const previous=new Map()
        function flush(){
            if(!ready)return
            const now=Date.now(), rows=[]
            for(const [symbol,feed] of feeds){
                const batch=feed.drain(now)
                const live=(rolling.get(symbol)??[]).filter(t=>t.at>now-windowMs)
                const ids=new Set(live.map(t=>t.contract+':'+t.seq))
                const incoming=batch.prints.filter(t=>!ids.has(t.contract+':'+t.seq))
                live.push(...incoming)
                rolling.set(symbol,live)
                if(batch.dropped)gaps.set(symbol,now)
                const dropped=batch.dropped||((gaps.get(symbol)??0)>now-windowMs?1:0)
                const row={...review(chains.get(symbol),{...batch,prints:live,dropped},now),symbol}
                if(incoming.length)appendFileSync(file('skaner-zdarzenia.jsonl'),JSON.stringify({...row,prints:incoming})+'\n')
                if(previous.get(symbol)!==row.status){
                    console.log(new Date(now).toISOString(),symbol,row.status)
                    appendFileSync(file('skaner-alerty.jsonl'),JSON.stringify({symbol,at:now,status:row.status})+'\n')
                }
                previous.set(symbol,row.status)
                rows.push(row)
            }
            publish(rows,now)
        }
        await new Promise((resolve,reject)=>{
            let done=false
            function finish(error){
                if(done)return
                done=true
                clearInterval(timer)
                try{flush()}catch(e){error=e}
                socket.close()
                if(error)reject(error)
                else resolve()
            }
            const timer=setInterval(()=>{
                try{
                    if(Date.now()>=until||(!ready&&Date.now()-start>20000))return finish()
                    flush()
                }catch(e){finish(e)}
            },10000)
            socket.onopen=()=>socket.send(JSON.stringify({action:'auth',params:key}))
            socket.onmessage=event=>{
                if(done)return
                try{
                    for(const m of JSON.parse(event.data)){
                        if(m.ev==='status'){
                            if(m.status==='auth_success'){
                                const params=[...owners.keys()].flatMap(id=>['Q.'+id,'T.'+id])
                                for(let i=0;i<params.length;i+=100) socket.send(JSON.stringify({action:'subscribe',params:params.slice(i,i+100).join(',')}))
                                ready=true
                            }else if(['auth_failed','error','not_authorized'].includes(m.status)){
                                denied=true;finish();return
                            }
                        }else if(ready) feeds.get(owners.get(m.sym))?.accept(m,Date.now())
                    }
                }catch{finish(Error('Nieprawidłowa odpowiedź strumienia.'))}
            }
            socket.onclose=()=>finish()
            socket.onerror=()=>finish()
        })
        if(denied)throw Error('Brak uprawnień do danych opcyjnych Massive.')
        if(Date.now()<until-1000){
            if(++failures>=3)throw Error('Trzy przerwy strumienia. Zatrzymano skaner.')
            await wait(failures*5000)
        }else failures=0
    }
}
async function main(){
    const [mode,...args]=process.argv.slice(2)
    if(mode!=='--sesja')throw Error('Skaner wyłączony. Wymaga jawnego trybu --sesja.')
    const symbols=[...new Set(args.length?args:focus)]
    if(!symbols.every(s=>focus.includes(s)))throw Error('Dozwolone są wyłącznie spółki z koszyka półprzewodników USA.')
    if(!inSession(Date.now()))throw Error('Poza sesją USA.')
    const key=process.env.MASSIVE_API_KEY
    if(!key)throw Error('Wymagany MASSIVE_API_KEY.')
    const lock=file('skaner-usa.lock')
    const fd=openSync(lock,'wx')
    try{await scan(symbols,key)}finally{closeSync(fd);unlinkSync(lock)}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)
    main().catch(e=>{console.error(e.message);process.exitCode=1})
