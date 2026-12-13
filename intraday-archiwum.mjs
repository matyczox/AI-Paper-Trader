import {existsSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {nyDate} from './sesje.mjs'

// Freeze the first observed OHLC. A later download may fill holes, never reprice a fill.
export function candleArchive(directory) {
    const days=new Map(), dirty=new Set()
    function read(day) {
        if(!days.has(day)) {
            let symbols={}
            if(directory) {
                const file=join(directory,day+'.json')
                if(existsSync(file)) symbols=JSON.parse(readFileSync(file,'utf8')).symbols
            }
            days.set(day,symbols)
        }
        return days.get(day)
    }
    function merge(sources,symbol,update) {
        const source=sources[symbol]??={byDay:{},splits:{}}
        Object.assign(source.splits,update.splits)
        for(const [day,additional] of Object.entries(update.byDay)) {
            const symbols=read(day)
            const old=symbols[symbol]??{bars:[],splits:{}}
            const byTime=new Map(old.bars.map(row=>[row.at,row]))
            for(const row of additional) if(!byTime.has(row.at)) byTime.set(row.at,row)
            const splits=Object.fromEntries(Object.entries(update.splits??{}).filter(([,s])=>nyDate.format(new Date(s.date*1000))===day))
            if(byTime.size!==old.bars.length || Object.keys(splits).some(key=>!old.splits[key])) {
                symbols[symbol]={bars:[...byTime.values()].sort((a,b)=>a.at-b.at),splits:{...old.splits,...splits}}
                dirty.add(day)
            }
            source.byDay[day]=(symbols[symbol]??old).bars
            Object.assign(source.splits,old.splits)
        }
    }
    function restore(sources,dates) {
        for(const day of dates) for(const [id,snapshot] of Object.entries(read(day))) {
            const target=sources[id]??={byDay:{},splits:{}}
            target.byDay[day]=snapshot.bars
            Object.assign(target.splits,snapshot.splits)
        }
    }
    function flush() {
        if(directory&&dirty.size) {
            mkdirSync(directory,{recursive:true})
            for(const day of dirty) {
                const file=join(directory,day+'.json'), temp=file+'.'+process.pid+'.tmp'
                writeFileSync(temp,JSON.stringify({day,symbols:read(day)}),'utf8')
                renameSync(temp,file)
                dirty.delete(day)
            }
        } else dirty.clear()
    }
    return {merge,restore,flush}
}

