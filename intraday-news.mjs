import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { download } from './papier.mjs'
import { isUsSession, nextDay, nyDate } from './sesje.mjs'
import { upcoming } from './raport.mjs'

const dayMs=86_400_000
const iso=ms=>new Date(ms).toISOString()
const dateOnly=value=>/^\d{4}-\d{2}-\d{2}$/.test(value??'')

export function normalizeNews(item,ids,kind,observedAt) {
    const at=Date.parse(item.publishedAt??item.acceptedAt)
    const text=item.title??item.label??item.form
    if(!Number.isFinite(at)||at>observedAt||typeof item.url!=='string'||!item.url.startsWith('https://')||!text) return null
    let url
    try {url=new URL(item.url)} catch {return null}
    url.hash=''
    for(const k of [...url.searchParams.keys()]) if(k.startsWith('utm_')) url.searchParams.delete(k)
    return {id:'L'+createHash('sha256').update(url.href).digest('hex').slice(0,12),at:iso(at),accessibleAt:iso(observedAt),
        ids:[...new Set(ids)].sort(),kind,text:String(text).slice(0,350),url:url.href,publisher:item.publisher??null}
}

export { openNewsJournal } from './intraday-news-journal.mjs'

export function seedArchivedNews(journal,root,now) {
    const dir=join(root,'archiwum-analiz')
    const cutoff=iso(+now-30*dayMs).slice(0,10)
    const paths=existsSync(dir)?readdirSync(dir).filter(x=>/^\d{4}-\d{2}-\d{2}T.*\.json$/.test(x)&&x.slice(0,10)>=cutoff)
        .sort().map(x=>join(dir,x)):[]
    paths.push(join(root,'analiza.json'),join(root,'rynek.json'))
    const items=[]
    for(const file of paths) {
        if(!existsSync(file)) continue
        let saved
        try {saved=JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''))} catch {continue}
        const observed=Date.parse(saved.availableAt??saved.at??saved.updated)
        if(!Number.isFinite(observed)||observed>+now) continue
        for(const group of [saved.news,saved.latestNews,saved.marketNews]) for(const [symbol,bundle] of Object.entries(group?.groups??{})) {
            for(const article of bundle.items??[]) {
                const ids=article.directSymbols?.length?article.directSymbols:/^[A-Z][A-Z0-9.-]{0,6}$/.test(symbol)?[symbol]:[]
                const row=normalizeNews(article,ids,'nagłówek z archiwum',observed)
                if(row&&Date.parse(row.at)>=+now-30*dayMs) items.push(row)
            }
        }
    }
    return journal.add(items.sort((a,b)=>Date.parse(a.accessibleAt)-Date.parse(b.accessibleAt)))
}

const timings={'time-pre-market':'przed otwarciem','time-after-hours':'po zamknięciu','time-not-supplied':'godzina niepodana'}
export function parseEarningsCalendar(payload,date,symbols,observedAt) {
    const data=payload?.data
    const millis=Date.parse((data?.asOf??'')+' UTC')
    const asOf=dateOnly(data?.asOf)?data.asOf:Number.isFinite(millis)?iso(millis).slice(0,10):null
    if(!data||asOf!==date||data.rows!==null&&!Array.isArray(data.rows)) throw new Error('Niepotwierdzona data kalendarza Nasdaq.')
    return (data.rows??[]).filter(row=>symbols.has(row.symbol)).map(row=>({
        date,symbol:row.symbol,kind:'earnings',status:'prognoza Nasdaq',
        timing:timings[row.time]??'godzina niepodana',epsForecast:row.epsForecast??null,observedAt,
        url:'https://www.nasdaq.com/market-activity/earnings?date='+date
    }))
}

export async function loadEarningsCalendar(now, symbols, {load=download,days=21}={}) {
    const today=nyDate.format(now)
    const through=iso(Date.parse(today+'T12:00Z')+days*dayMs).slice(0,10)
    const set=new Set(symbols)
    const dateList=[]
    for(let date=today;date<=through;date=nextDay(date)) if(isUsSession(date)) dateList.push(date)
    const observedAt=now.toISOString()
    const rows=[], failed=new Set()
    async function pull(date) {
        try {
            const raw=await load('https://api.nasdaq.com/api/calendar/earnings?date='+date,{timeout:6})
            rows.push(...parseEarningsCalendar(JSON.parse(raw),date,set,observedAt))
            failed.delete(date)
        } catch {failed.add(date)}
    }
    for(let i=0;i<dateList.length;i+=5) await Promise.all(dateList.slice(i,i+5).map(pull))
    await Promise.all([...failed].slice(0,5).map(pull))
    const known=upcoming.filter(row=>dateOnly(row.date)&&row.date>=today&&(!row.announcedDate||row.announcedDate<=today)&&
        (row.symbol==='Rynek'||set.has(row.symbol)))
    const confirmed=new Set(known.filter(row=>row.kind==='earnings'&&row.status==='emitent potwierdził').map(row=>row.symbol))
    const projected=rows.filter(row=>!confirmed.has(row.symbol)).sort((a,b)=>a.date.localeCompare(b.date))
    const nearest=new Map()
    for(const row of projected) if(!nearest.has(row.symbol)) nearest.set(row.symbol,row)
    const projectedUnique=[...nearest.values()]
    return {observedAt,coverage:{from:today,through,missing:[...failed].sort(),requested:dateList.length},
        events:[...known,...projectedUnique].sort((a,b)=>a.date.localeCompare(b.date)||a.symbol.localeCompare(b.symbol))}
}