import { appendFileSync, existsSync, readFileSync } from 'node:fs'

const dayMs = 86_400_000

export function openNewsJournal(file=null) {
    const store=new Map(), pending=[]
    function merge(row) {
        const at=Date.parse(row?.at), seen=Date.parse(row?.accessibleAt)
        if(typeof row?.id!=='string'||!Number.isFinite(at)||!Number.isFinite(seen)||at>seen||
            !Array.isArray(row.ids)||typeof row.url!=='string') return null
        let item=store.get(row.id)
        let changed=false
        if(!item) {
            item={base:row,bySymbol:new Map()}
            store.set(row.id,item)
            changed=true
        } else if(seen<Date.parse(item.base.accessibleAt)) {
            item.base=row
            changed=true
        }
        for(const id of row.ids) if(seen<(item.bySymbol.get(id)??Infinity)) {
            item.bySymbol.set(id,seen)
            changed=true
        }
        return changed?row:null
    }
    if(file&&existsSync(file)) for(const line of readFileSync(file,'utf8').split(/\r?\n/)) {
        if(!line.trim()) continue
        try {merge(JSON.parse(line))} catch {}
    }
    return {
        add(rows) {
            const changed=rows.map(merge).filter(Boolean)
            if(file) {
                pending.push(...changed)
                if(pending.length) {
                    appendFileSync(file,'\n'+pending.map(row=>JSON.stringify(row)).join('\n')+'\n','utf8')
                    pending.length=0
                }
            }
            return changed.length
        },
        at(now,{days=30}={}) {
            const cutoff=+now-days*dayMs
            return [...store.values()].filter(({base})=>Date.parse(base.at)>=cutoff&&Date.parse(base.accessibleAt)<=+now)
                .map(({base,bySymbol})=>({...base,ids:[...bySymbol].filter(([,seen])=>seen<=+now).map(([id])=>id).sort()}))
                .sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))
        },
        get size() {return store.size}
    }
}
