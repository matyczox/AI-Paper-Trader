import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { createIntradayEngine } from './intraday-engine.mjs'

const argv=process.argv.slice(2)
const [dataDir, stateFile, contextFile, mode, ...args] = argv[0]==='powtorka-5m' ? argv.slice(1) : argv
if (!dataDir || !stateFile || !contextFile || !mode) {
    throw new Error('Składnia: papier powtorka-5m <dane> <stan.json> <kontekst.json lub -> <brief|pack|candles|research|step|resume>')
}
const dir = resolve(dataDir)
const statePath = resolve(stateFile)
assert.ok(!['plan-ai.json','proby.json','proby-hashe.json','dziennik.json','analiza.json','rynek.json'].includes(basename(statePath).toLowerCase()),
    'Użyj nowego pliku stanu powtórki, poza stanem głównego portfela.')
assert.ok(!statePath.toLowerCase().startsWith(dir.toLowerCase()+sep) && statePath.toLowerCase()!==dir.toLowerCase(),
    'Podaj ścieżkę do stanu poza folderem danych.')
assert.ok(dirname(statePath)!==statePath && existsSync(dirname(statePath)), 'Folder docelowy stanu musi istnieć.')
const readJson = file => JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''))
const read = file => readJson(join(dir,file))
const source = read('bars.json')
const history = read('inputs.json').data
const funding = read('funding-hourly.json')
const context = contextFile==='-' ? {} : readJson(resolve(contextFile))
assert.ok(contextFile==='-' || statePath.toLowerCase()!==resolve(contextFile).toLowerCase(), 'Stan wymaga odrębnego pliku.')
const {newState,packet,brief,advance,apply,researchPacket,closedBars,currentDay,barCount,indexes,codes,time,iso} =
    createIntradayEngine({source,history,funding,events:read('events.json'),context})
const round = x => Number.isFinite(x) ? Number(x.toFixed(2)) : null

function load() {
    if(!existsSync(statePath)) return newState()
    const state=readJson(statePath)
    assert.ok(Number.isInteger(state.dayIndex)&&Array.isArray(state.log)&&Array.isArray(state.orders)&&Array.isArray(state.events),
        'Podany plik nie zawiera stanu powtórki.')
    return state
}
function save(state) {
    const temp=statePath+'.tmp'
    writeFileSync(temp,JSON.stringify(state,null,2),'utf8')
    renameSync(temp,statePath)
}
const s=load()
if(mode==='brief') brief(s)
else if(mode==='pack') console.log(JSON.stringify(packet(s)))
else if(mode==='research') console.log(JSON.stringify(researchPacket(s,args[0]),null,2))
else if(mode==='candles') {
    assert.ok(!s.finished)
    const symbol=codes[args[0]] ?? (indexes.includes(args[0])?args[0]:null)
    assert.ok(symbol,'Nieznany symbol')
    const count=Number(args[1]??18)
    assert.ok(Number.isInteger(count)&&count>0&&count<=barCount(currentDay(s)))
    const rows=closedBars(s,symbol).slice(-count).map(b=>[time(b.at),...[b.open,b.high,b.low,b.close].map(x=>round(x)),b.volume])
    console.log(JSON.stringify({id:args[0],cutoff:time(s.cursor),columns:'start ET O H L C volume',rows}))
} else if(mode==='step') {
    assert.ok(!s.advance,'Przerwana symulacja, użyj resume')
    const d=JSON.parse(readFileSync(0,'utf8').replace(/^\uFEFF/,''))
    if(d.mode==='done'&&d.next===undefined) d.next='next'
    const decisionPacket=packet(s)
    const copy=apply(s,d)
    const record={i:++copy.decisionCount,cursor:s.cursor,day:currentDay(s),at:iso(s.cursor),input:decisionPacket,
        decision:d,previousHash:copy.log.at(-1)?.hash??null}
    record.hash=createHash('sha256').update(JSON.stringify(record)).digest('hex')
    copy.log.push(record)
    copy.reported=s.events.length
    copy.advance={next:d.next,wake:d.wake??[]}
    save(copy)
    advance(copy,d.next,d.wake??[])
    delete copy.advance
    save(copy)
    brief(copy)
} else if(mode==='resume') {
    assert.ok(s.advance,'Brak przerwanej symulacji')
    advance(s,s.advance.next,s.advance.wake)
    delete s.advance
    save(s)
    brief(s)
} else throw new Error('Polecenia: brief, pack, candles S02 18, research S02, step (stdin), resume')