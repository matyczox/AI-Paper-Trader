import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { download } from './papier.mjs'
import { estimates } from './zrodla.mjs'
import { traded } from './intraday-feed.mjs'
import { companies } from './obserwacja.mjs'
import { sandiskSplit } from './splity.mjs'

export const consensusSymbols = [...new Set([...traded, ...Object.keys(companies)])]
const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
const hour = 3_600_000
const iso = time => new Date(time).toISOString()
const splitBasis = 'SNDK-2026-11-20-post-8to1'
const splitGuidance = 'https://investor.sandisk.com/news-releases/news-release-details/sandisk-reports-fiscal-first-quarter-2027-financial-results'
const providerNumber = value => typeof value === 'number' && Number.isFinite(value) ? value :
    typeof value === 'string' && /^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(value) ? Number(value.replaceAll(',','')) : null

export function nasdaqEstimates(symbol, raw, observedAt) {
    if (!traded.includes(symbol) || raw?.symbol?.toUpperCase() !== symbol) throw Error('Nasdaq nie potwierdził symbolu.')
    const periods = []
    for (const [table,annual] of [[raw.quarterlyForecast,false],[raw.yearlyForecast,true]]) {
        for (const row of table?.rows ?? []) {
            const label = /^([A-Z][a-z]{2}) (20\d{2})$/.exec(row.fiscalEnd)
            const month = months.indexOf(label?.[1]) + 1
            const eps = providerNumber(row.consensusEPSForecast)
            if (!month || eps === null || !(providerNumber(row.noOfEstimates) > 0)) continue
            const endMonth = label[2] + '-' + String(month).padStart(2,'0')
            periods.push({period:(annual?'FY ':'Q ') + endMonth, annual, endMonth, current:eps, analysts:providerNumber(row.noOfEstimates)})
        }
    }
    if (!periods.some(p=>!p.annual)) throw Error('Brak konsensusu kwartalnego Nasdaq.')
    return {symbol, source:'https://www.nasdaq.com/market-activity/stocks/'+symbol.toLowerCase()+'/earnings',
        observedAt, currency:'USD', mode:'EPS konsensusu Nasdaq/Zacks', periods}
}

export function naverEstimates(symbol, raw, observedAt) {
    const code = symbol.split('.')[0]
    if (companies[symbol]?.currency !== 'KRW' || raw?.itemCode !== code || raw.financePeriodType !== 'annual' ||
        raw.financeInfo?.itemCode !== code) throw Error('Naver nie potwierdził spółki lub okresu.')
    const {trTitleList,rowList} = raw.financeInfo
    const value = (label,key) => providerNumber(rowList.find(r=>r.title===label)?.columns?.[key]?.value)
    const forecasts = trTitleList.filter(p=>p.isConsensus === 'Y' && /^20\d{2}(0[1-9]|1[0-2])$/.test(p.key))
        .sort((a,b)=>a.key.localeCompare(b.key)).slice(0,2)
    const periods = forecasts.flatMap((entry,i)=>{
        const eps = value('EPS',entry.key), revenue = value('매출액',entry.key)
        if (eps === null) return []
        const year = entry.key.slice(0,4)
        // Naver's financial highlights list revenue in 억원 (100 million KRW) and EPS in won/share.
        return [{period:(i?'Next':'Current')+' Year ('+year+')', annual:true, endMonth:year+'-'+entry.key.slice(4),
            current:eps, revenueAvg:revenue===null?null:revenue*100_000_000, revenueCurrency:'KRW'}]
    })
    if (!periods.length) throw Error('Brak prognoz rocznych Naver.')
    return {symbol, source:'https://m.stock.naver.com/api/stock/'+code+'/finance/annual',
        observedAt, currency:'KRW', mode:'EPS z konsensusu Naver/FnGuide', periods}
}

export function verifySandisk(est, quarters) {
    if (!(est?.symbol==='SNDK' && est.basisWarning) || quarters?.symbol!=='SNDK') return
    // Compare to the issuer's explicitly pre-split $55–57 Q2 outlook and cross-check both panels.
    // Guidance identifies the unit only, never substitutes for a consensus estimate.
    quarters.basisWarning = est.basisWarning
    if (est.mode !== 'skorygowany EPS') return
    const anchor = est.periods.find(p=>p.period==='Current Qtr. (Dec 2026)')?.current
    if (!(anchor >= 55/8*0.88 && anchor <= 57/8*1.12)) return
    const other = new Map(quarters.periods.map(p=>[(p.annual?'Y':'Q')+(p.annual?p.endMonth.slice(0,4):p.endMonth),p.current]))
    const ratios = est.periods.map(p=>{
        const year = /\((\d{4})\)$/.exec(p.period)?.[1]
        const quarter = /\(([A-Z][a-z]{2}) (\d{4})\)$/.exec(p.period)
        const key = p.annual && year ? 'Y'+year : quarter ? 'Q'+quarter[2]+'-'+String(months.indexOf(quarter[1])+1).padStart(2,'0') : ''
        return p.current > 0 && other.has(key) ? other.get(key)/p.current : NaN
    })
    const consistent = factor=>ratios.length>=4 && ratios.every(r=>Math.abs(r/factor-1)<0.16)
    if (!consistent(sandiskSplit.factor) && !consistent(1)) return
    est.basis = splitBasis
    est.basisWarning = 'Bieżący EPS zweryfikowano na podstawie po splicie 8:1. Rewizje EPS wymagają tej samej potwierdzonej podstawy w obu odczytach.'
    est.basisEvidence = [sandiskSplit.source,splitGuidance,quarters.source]
    if (consistent(1)) {
        quarters.basis=splitBasis
        quarters.basisEvidence=est.basisEvidence
    }
}

async function loadSymbol(symbol,now) {
    const korean = companies[symbol]?.currency === 'KRW'
    const primary = async()=>{
        try {return await estimates(symbol,now)}
        catch (error) {
            if (!korean) throw error
            const url='https://m.stock.naver.com/api/stock/'+symbol.split('.')[0]+'/finance/annual'
            return naverEstimates(symbol,JSON.parse(await download(url,{timeout:8})),iso(Date.now()))
        }
    }
    const secondary = async()=>{
        if (korean) return null
        const url='https://api.nasdaq.com/api/analyst/'+symbol+'/earnings-forecast'
        const raw=JSON.parse(await download(url,{timeout:8}))
        return nasdaqEstimates(symbol,raw.data,iso(Date.now()))
    }
    const [y,n] = await Promise.allSettled([primary(),secondary()])
    const est=y.value, quarters=n.value, errors={}
    if (!est) errors.estimates='Brak potwierdzonego konsensusu rocznego'
    if (!korean && !quarters) errors.quarters='Brak osobnej serii kwartalnej'
    if (quarters?.symbol==='SNDK' && +now>=Date.parse(sandiskSplit.date) &&
        +now<Date.parse(sandiskSplit.date)+90*24*hour) quarters.basisWarning='Sprawdź podstawę EPS po splicie 8:1.'
    verifySandisk(est,quarters)
    return {estimates:est??null, quarters:quarters??null, errors}
}

function archiveFiles(root) {
    return existsSync(root)?readdirSync(root,{withFileTypes:true})
        .filter(e=>e.isFile() && e.name.endsWith('.json')).map(e=>join(root,e.name)).sort():[]
}

export function openConsensusJournal({directory,sharedDirectory=directory,symbols=consensusSymbols,loader=loadSymbol,clock=Date.now}) {
    const root=join(resolve(directory),'portfel-5m','konsensus')
    const sharedRoot=join(resolve(sharedDirectory),'portfel-5m','konsensus')
    const series=Object.fromEntries(symbols.map(symbol=>[symbol,{estimates:[],quarters:[]}]))
    const scanned=new Set(), attempts=new Map()
    let busy=null, scanAt=-Infinity
    const warnings={}
    function add(symbol,kind,row,availableAt,legacy=false) {
        if (row?.symbol!==symbol || !row?.periods?.length || !series[symbol] || !Number.isFinite(availableAt)) return
        const sourceAt=Date.parse(row.observedAt)
        if (!Number.isFinite(sourceAt)) return
        // The original US Yahoo parser accepted these archive rows only after validating USD.
        const migrated=legacy && !row.currency && traded.includes(symbol) && row.source==='https://finance.yahoo.com/quote/'+symbol+'/analysis/'?
            {...row,currency:'USD'}:row
        const item={...migrated,observedAt:iso(Math.max(sourceAt,availableAt))}
        const list=series[symbol][kind]
        if (list.some(r=>r.observedAt===item.observedAt && r.source===item.source)) return
        list.push(item)
        list.sort((a,b)=>a.observedAt.localeCompare(b.observedAt))
    }
    function scan(force=false) {
        const at=clock()
        if (!force && at-scanAt<60_000) return
        scanAt=at
        const sources=new Map([[join(resolve(sharedDirectory),'archiwum-analiz'),'legacy'],[sharedRoot,'journal'],[root,'journal']])
        for (const [folder,type] of sources) for (const file of archiveFiles(folder)) {
            if (scanned.has(file)) continue
            try {
                const obj=JSON.parse(readFileSync(file,'utf8'))
                if (type==='legacy') {
                    const time=Math.max(Date.parse(obj.at),Date.parse(obj.availableAt??obj.at),statSync(file).mtimeMs)
                    for (const [symbol,row] of Object.entries(obj.research??{})) add(symbol,'estimates',row.estimates,time,true)
                } else if (obj.version===1) {
                    const time=Date.parse(obj.availableAt)
                    for (const [symbol,row] of Object.entries(obj.rows??{})) {
                        add(symbol,'estimates',row.estimates,time)
                        add(symbol,'quarters',row.quarters,time)
                    }
                }
                scanned.add(file)
                delete warnings[file]
            } catch {warnings[file]='Nieczytelny plik historii konsensusu'}
        }
    }
    function histories() {scan();return series}
    async function update(now,force) {
        scan(true)
        const asOf=+now, rows={}, errors={}, needed=symbols.filter(symbol=>{
            const a=attempts.get(symbol)
            if (force) return true
            if (a && asOf-a.time<(a.failed?hour/2:4*hour)) return false
            // Require a new capture on restart when the active sources are old or partial.
            const list=series[symbol], kinds=traded.includes(symbol)?['estimates','quarters']:['estimates']
            return !kinds.every(k=>{
                const t=Date.parse(list[k].at(-1)?.observedAt)
                return t<=asOf && asOf-t<4*hour
            })
        })
        let cursor=0
        await Promise.all(Array.from({length:Math.min(3,needed.length)},async()=>{
            while(cursor<needed.length) {
                const symbol=needed[cursor++]
                try {
                    const row=await loader(symbol,now)
                    const valid=k=>row[k]?.symbol===symbol && row[k]?.periods?.length
                    const faults={...row.errors}
                    if (!valid('estimates')) faults.estimates??='Brak prognoz'
                    if (traded.includes(symbol) && !valid('quarters')) faults.quarters??='Brak kwartałów'
                    if (Object.keys(faults).length) errors[symbol]=Object.values(faults).join(' · ')
                    if (valid('estimates') || valid('quarters')) rows[symbol]={
                        estimates:valid('estimates')?row.estimates:null,quarters:valid('quarters')?row.quarters:null}
                } catch {errors[symbol]='Błąd pobrania konsensusu'}
            }
        }))
        const end=clock(), availableAt=iso(end)
        if (Object.keys(rows).length) {
            mkdirSync(root,{recursive:true})
            const target=join(root,availableAt.replaceAll(':','-')+'-'+randomUUID()+'.json')
            const tmp=target+'.tmp'
            writeFileSync(tmp,JSON.stringify({version:1,availableAt,rows})+'\n',{flag:'wx'})
            renameSync(tmp,target)
            for (const [symbol,row] of Object.entries(rows)) {
                add(symbol,'estimates',row.estimates,end)
                add(symbol,'quarters',row.quarters,end)
            }
            scanned.add(target)
        }
        for (const symbol of needed) attempts.set(symbol,{time:end,failed:Boolean(errors[symbol]),error:errors[symbol]})
        for (const symbol of symbols) if(attempts.get(symbol)?.error) errors[symbol]=attempts.get(symbol).error
        if (Object.keys(warnings).length) errors.archive='Nieczytelne pliki archiwum: '+Object.keys(warnings).length
        const latest=symbols.map(symbol=>series[symbol].estimates.findLast(item=>Date.parse(item.observedAt)<=end)?.observedAt).filter(Boolean).sort()
        return {covered:latest.filter(at=>end-Date.parse(at)<7*24*hour).length,
            errors,requested:needed.length,availableAt,latestAt:latest.at(-1)??null}
    }
    return {histories,refresh(now=new Date(clock()),{force=false}={}) {
        if (!busy) busy=update(now,force).finally(()=>{busy=null})
        return busy
    }}
}

