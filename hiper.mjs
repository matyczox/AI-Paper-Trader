import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { promisify } from 'node:util'
import { json, locked, path, save } from './papier.mjs'
import { trackSource } from './zdarzenia.mjs'

const config = 'hiper-obserwowane.json'
const root = 'https://api.hyperliquid.xyz/info'
const docs = 'https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint'
const addressPattern = /^0x[a-f0-9]{40}$/i
const handlePattern = /^@?[a-z0-9_]{1,15}$/i
const dexPattern = /^[a-z0-9_-]{1,32}$/i
const run = promisify(execFile)
const local = new Intl.DateTimeFormat('pl-PL',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Warsaw'})

function addressOf(input) {
    const text = String(input ?? '').trim()
    if (addressPattern.test(text)) return text.toLowerCase()
    let url
    try { url = new URL(text) } catch { throw new Error('Podaj publiczny adres portfela 0x albo adres jego strony w eksploratorze.') }
    const hosts = ['app.hyperliquid.xyz','explorer.hyperliquid.xyz','hypurrscan.io','hyperdash.info','www.hypurrscan.io']
    if (url.protocol !== 'https:' || !hosts.includes(url.hostname) || url.username || url.password || url.port) {
        throw new Error('Podaj link HTTPS do obsługiwanego eksploratora Hyperliquid.')
    }
    const value = url.pathname.split('/').filter(Boolean).at(-1)
    if (!addressPattern.test(value ?? '')) throw new Error('Link powinien kończyć się publicznym adresem 0x.')
    return value.toLowerCase()
}

function labelOf(input) {
    if (!handlePattern.test(String(input ?? ''))) throw new Error('Podaj etykietę konta, np. @cmsinvests.')
    return '@' + input.replace(/^@/,'').toLowerCase()
}

function evidenceUrl(input) {
    const url = new URL(input)
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Źródło musi mieć publiczny adres HTTPS.')
    return url.href
}

function profiles() {
    if (!existsSync(path(config))) return []
    const rows = json(path(config))
    if (!Array.isArray(rows) || rows.some(row => !row || typeof row.label !== 'string' ||
        (row.address !== null && !addressPattern.test(row.address ?? '')))) {
        throw new Error('Nieprawidłowa lista obserwacji Hyperliquid.')
    }
    return rows
}

async function storeTarget(label, address, source) {
    const result = await locked(() => {
        const saved = profiles()
        const id = label ?? address
        const previous = saved.find(row => row.label === id)
        if (previous?.address && !address) return previous
        const row = {
            label:id, address, profileSource:!address ? source ?? previous?.profileSource ?? null : previous?.profileSource ?? null,
            addressSource:address ? source ?? (previous?.address === address ? previous.addressSource : null) : null,
            attribution:address ? (label ? 'adres podany do obserwacji' : 'adres publiczny') : 'adres nieustalony',
            updatedAt:new Date().toISOString(),
        }
        save(config,JSON.stringify([...saved.filter(item=>item.label!==id),row],null,2)+'\n')
        return row
    })
    return result
}

// Every request is a documented public read through /info. Queries require an address only.
async function info(payload, timeout = 9) {
    const args = ['-fsS','--max-time',String(timeout),'-H','Content-Type: application/json',
        '--data-raw',JSON.stringify(payload),root]
    const { stdout } = await trackSource({ name:'hyperliquid', host:'api.hyperliquid.xyz', path:'/info' },
        () => run('curl.exe',args,{encoding:'utf8',windowsHide:true,maxBuffer:5_000_000}))
    return JSON.parse(stdout)
}

async function venues() {
    try {
        const peers = await info({type:'perpDexs'})
        if (!Array.isArray(peers)) throw new Error('Brak listy rynków.')
        const found = peers.flatMap(row=>dexPattern.test(row?.name ?? '')?[row.name]:[])
        return { names:[...new Set(['',...found])], partial:false }
    } catch { return { names:['','xyz'], partial:true } }
}

const labelDex = name => name || 'Hyperliquid'
const valueNumber = value => (value===undefined||value===null||value===''||typeof value==='boolean') ?
    null : Number.isFinite(Number(value)) ? Number(value) : null
const when = value => Number.isFinite(value) && value > 0 && Number.isFinite(+new Date(value)) ?
    new Date(value).toISOString() : null

function decodePositions(payload,dex) {
    if (!Array.isArray(payload?.assetPositions)) throw new Error('Brak tablicy pozycji.')
    return payload.assetPositions.flatMap(row=>{
        const p = row?.position
        const signed = valueNumber(p?.szi)
        if (!signed || typeof p.coin !== 'string') return []
        return [{ dex:labelDex(dex),coin:p.coin,side:signed>0?'LONG':'SHORT',size:Math.abs(signed),
            entry:valueNumber(p.entryPx),sizeUsd:valueNumber(p.positionValue),
            leverage:valueNumber(p.leverage?.value),liquidation:valueNumber(p.liquidationPx),
            unrealizedPnl:valueNumber(p.unrealizedPnl),roe:valueNumber(p.returnOnEquity) }]
    })
}

function decodeFills(payload,limit) {
    if (!Array.isArray(payload)) throw new Error('Brak tablicy wykonań.')
    return payload.filter(row=>typeof row?.coin==='string'&&when(row.time))
        .sort((a,b)=>b.time-a.time).slice(0,limit).map(f=>({
            coin:f.coin,at:when(f.time),direction:typeof f.dir==='string'?f.dir:null,side:f.side==='B'?'kupno':f.side==='A'?'sprzedaż':null,
            price:valueNumber(f.px),size:valueNumber(f.sz),closedPnl:valueNumber(f.closedPnl),fee:valueNumber(f.fee),
            feeToken:typeof f.feeToken==='string'?f.feeToken:null,hash:typeof f.hash==='string'?f.hash:null,
        }))
}

async function walletView(target,markets,limit) {
    const { address } = target
    const positions = [], errors = {}, coverage = []
    const fillsLoad = info({type:'userFills',user:address,aggregateByTime:false})
        .then(raw=>({fills:decodeFills(raw,limit)}),()=>({error:'API nie zwróciło wykonań.'}))
        .catch(()=>({error:'Nieprawidłowy format wykonań.'}))
    for (let offset=0; offset<markets.names.length; offset+=4) {
        const batch = markets.names.slice(offset,offset+4)
        const result = await Promise.allSettled(batch.map(async dex=>{
            const state = await info({type:'clearinghouseState',user:address,dex})
            return { positions:decodePositions(state,dex), at:when(state.time) }
        }))
        for (const [i,readout] of result.entries()) {
            const dex = labelDex(batch[i])
            if (readout.status==='fulfilled') {
                positions.push(...readout.value.positions)
                coverage.push({ dex, at:readout.value.at })
            } else errors[dex]='Odczyt pozycji chwilowo niedostępny.'
        }
    }
    const history = await fillsLoad
    if (history.error) errors.historia=history.error
    if (markets.partial) errors.rynki='Lista rynków HIP-3 chwilowo niedostępna. Sprawdzono rynek główny i xyz.'
    return { ...target, status:coverage.length ? 'odczyt' : 'brak_danych', coverage, positions,
        fills:history.fills ?? [], errors, explorer:'https://app.hyperliquid.xyz/explorer/address/' + address }
}

async function readProfiles(list,limit) {
    const hasAddresses = list.some(row=>row.address)
    const markets = hasAddresses ? await venues() : null
    const accounts = []
    for (const row of list) {
        accounts.push(row.address ? await walletView(row,markets,limit) :
            {...row,status:'oczekuje_na_adres'})
    }
    return { at:new Date().toISOString(), docs, accounts, error:null }
}

async function watchHyperliquid(limit=8) {
    try { return await readProfiles(profiles(),limit) }
    catch(error) { return { at:new Date().toISOString(),docs,accounts:[],error:error.message } }
}

const tradeDocs = 'https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/subscriptions'
const walletLimit = 32

function tradesFromStream(coins) {
    return new Promise(resolve => {
        const batches = new Map()
        const socket = new WebSocket('wss://api.hyperliquid.xyz/ws')
        const finish = () => {
            clearTimeout(timer)
            if (socket.readyState < WebSocket.CLOSING) socket.close()
            resolve(batches)
        }
        const timer = setTimeout(finish, 4000)
        socket.addEventListener('open', () => {
            for (const coin of coins) socket.send(JSON.stringify({ method: 'subscribe', subscription: { type: 'trades', coin } }))
        })
        socket.addEventListener('message', event => {
            let payload
            try { payload = JSON.parse(event.data) } catch { return }
            if (payload.channel !== 'trades' || !Array.isArray(payload.data)) return
            for (const coin of coins) {
                if (batches.has(coin)) continue
                const rows = payload.data.filter(row => row?.coin === coin && Array.isArray(row.users))
                if (rows.length) batches.set(coin, rows)
            }
            if (batches.size === coins.length) finish()
        })
        socket.addEventListener('error', finish)
        socket.addEventListener('close', finish)
    })
}

function walletSample(rows, coin) {
    const now = Date.now()
    const trades = rows.filter(row => row?.coin === coin && when(row.time) && row.time <= now && Array.isArray(row.users))
        .sort((a, b) => b.time - a.time)
    const addresses = [...new Set(trades.flatMap(row => row.users.filter(user => addressPattern.test(user ?? ''))
        .map(user => user.toLowerCase())))]
    return { count: trades.length, from: when(trades.at(-1)?.time), to: when(trades[0]?.time),
        addresses: addresses.slice(0, walletLimit), addressesFound: addresses.length }
}

function countLeverage(coin, sample, states) {
    const checked = sample.addresses.filter(wallet => states.has(wallet))
    const positions = checked.flatMap(wallet => {
        const position = states.get(wallet).find(row => row.coin === coin)
        return position ? [position] : []
    })
    const known = positions.filter(position => position.leverage >= 1)
    const leveraged = known.filter(position => position.leverage > 1)
    const bySide = Object.fromEntries(['LONG', 'SHORT'].map(side => [
        side, { open: positions.filter(p => p.side === side).length,
            leveraged: leveraged.filter(p => p.side === side).length,
            atLeast5x: leveraged.filter(p => p.side === side && p.leverage >= 5).length },
    ]))
    return { tradesSampled: sample.count, tradesFrom: sample.from, tradesThrough: sample.to,
        addressesFound: sample.addressesFound, addressesSampled: sample.addresses.length, addressesChecked: checked.length,
        addressesUnavailable: sample.addresses.length - checked.length, openPositions: positions.length,
        knownLeverage: known.length, withLeverage: leveraged.length,
        shareWithLeverage: known.length ? leveraged.length / known.length : null,
        bySide, method: 'Próba adresów z ostatnich transakcji. Liczy otwarte pozycje z ustawieniem dźwigni >1×. Jeden uczestnik może mieć kilka adresów. Próba obejmuje aktywnych traderów i część rynku.' }
}

async function marketLeverageSamples(coins, load = info, stream = tradesFromStream) {
    if (!coins.length) return {}
    const recent = await stream(coins).catch(() => new Map())
    const samples = await Promise.all(coins.map(async coin => {
        if (recent.has(coin)) return [coin, walletSample(recent.get(coin), coin)]
        try {
            const rows = await load({ type: 'recentTrades', coin }, 4)
            if (!Array.isArray(rows)) throw new Error('Brak tablicy transakcji')
            return [coin, walletSample(rows, coin)]
        } catch {
            return [coin, walletSample([], coin)]
        }
    }))
    const wallets = [...new Set(samples.flatMap(([, sample]) => sample.addresses))]
    const states = new Map()
    for (let i = 0; i < wallets.length; i += 8) {
        await Promise.all(wallets.slice(i, i + 8).map(async user => {
            try {
                states.set(user, decodePositions(await load({ type: 'clearinghouseState', user, dex: 'xyz' }, 4), 'xyz'))
            } catch { /* read failed; the sample denominator exposes missing wallets */ }
        }))
    }
    const observedAt = new Date().toISOString()
    return Object.fromEntries(samples.map(([coin, sample]) => [coin, {
        observedAt, source: tradeDocs, ...countLeverage(coin, sample, states),
    }]))
}

async function stockPerps(symbols, withLeverageSample = false) {
    const dex = 'xyz'
    const [meta, contexts] = await info({ type: 'metaAndAssetCtxs', dex })
    if (!Array.isArray(meta?.universe) || !Array.isArray(contexts) || meta.universe.length !== contexts.length) {
        throw new Error('Brak spójnego zestawu kontraktów i notowań Hyperliquid')
    }
    const codes = new Map(symbols.map(symbol => ['xyz:' + ({ '005930.KS': 'SMSN', '000660.KS': 'SKHX' }[symbol] ?? symbol), symbol]))
    const items = Object.fromEntries(meta.universe.flatMap((contract, i) => {
        const symbol = codes.get(contract.name)
        if (!symbol || contract.isDelisted === true || !contexts[i]) return []
        const mark = valueNumber(contexts[i].markPx)
        const interest = valueNumber(contexts[i].openInterest)
        return [[symbol, { contract: contract.name, maxLeverage: valueNumber(contract.maxLeverage),
            mark, openInterest: interest, openInterestApproxUsd: mark > 0 && interest >= 0 && interest !== null ? mark * interest : null,
            funding: valueNumber(contexts[i].funding), dailyNotionalVolume: valueNumber(contexts[i].dayNtlVlm) }]]
    }))
    const observedAt = new Date().toISOString()
    if (withLeverageSample) {
        const snapshots = await marketLeverageSamples(Object.values(items).map(row => row.contract))
        for (const row of Object.values(items)) row.leverageSample = snapshots[row.contract]
    }
    return { observedAt, venue: 'Hyperliquid XYZ', source: docs + '/perpetuals', items,
        method: 'Dźwignia maksymalna kontraktu. Open interest i funding opisują ten rynek kontraktów perpetual.' }
}

function printHyper(report) {
    if (report.error) console.log(report.error)
    if (!report.accounts.length && !report.error) console.log('Lista obserwowanych portfeli Hyperliquid jest pusta.')
    for (const row of report.accounts) {
        console.log(row.label + ' · ' + (row.address ?? 'oczekuje na publiczny adres 0x'))
        if (!row.address) {
            if (row.profileSource) console.log(row.profileSource)
            continue
        }
        if (row.addressSource) console.log(row.addressSource)
        console.log('Rynki z odczytem · ' + (row.coverage.map(item=>item.dex).join(', ')||'brak'))
        for (const p of row.positions) {
            console.log(p.coin + ' · ' + p.side + ' · ilość ' + p.size + ' · wejście ' + (p.entry??'—') +
                ' · dźwignia ' + (p.leverage??'—') + ' · otwarty PnL ' + (p.unrealizedPnl??'—'))
        }
        for (const f of row.fills) {
            console.log(local.format(new Date(f.at))+' · '+f.coin+' · '+(f.direction??f.side??'—')+
                ' · '+(f.size??'—')+' po '+(f.price??'—')+' · closed PnL '+(f.closedPnl??'—'))
        }
        for (const [key,value] of Object.entries(row.errors)) console.log(key + ' · ' + value)
    }
}

async function hyperCommand(args) {
    const [command,...tail] = args
    const machine = tail.includes('--json')
    const values = tail.filter(item=>item!=='--json')
    if (command==='hl-obserwuj') {
        if (!values.length || values.length>3) {
            throw new Error('Składnia: hl-obserwuj <adres 0x> albo hl-obserwuj @konto [adres 0x lub -] [link źródła]')
        }
        const named = values[0].startsWith('@')
        const label = named ? labelOf(values[0]) : null
        const raw = named ? values[1] : values[0]
        const address = !raw || raw==='-' ? null : addressOf(raw)
        if (!named && (!address||values.length!==1)) throw new Error('Bez etykiety podaj wyłącznie adres portfela.')
        const source = values[2] ? evidenceUrl(values[2]) : null
        const prospect = await storeTarget(label,address,source)
        if (machine) console.log(JSON.stringify(prospect,null,2))
        else console.log(prospect.label + ' · ' + (prospect.address ?? 'oczekuje na publiczny adres 0x'))
        return
    }
    let limit = 10
    const option = values.indexOf('--limit')
    if (option>=0) {
        limit = Number(values[option+1])
        if (!Number.isInteger(limit)||limit<1||limit>40) throw new Error('Limit wykonań to 1–40.')
        values.splice(option,2)
    }
    if (values.length>1||values[0]?.startsWith('--')) throw new Error('Składnia: papier hyperliquid [@konto lub adres 0x] [--limit N] [--json]')
    const target = values[0]
    let output
    if (target?.startsWith('@')) {
        const label = labelOf(target)
        const item = profiles().find(row=>row.label===label)
        if (!item) throw new Error('Konta nie ma na liście obserwacji Hyperliquid.')
        output = await readProfiles([item],limit)
    } else if (target) {
        const address = addressOf(target)
        output = await readProfiles([{label:address,address,addressSource:null,attribution:'adres publiczny'}],limit)
    } else output = await watchHyperliquid(limit)
    if (machine) console.log(JSON.stringify(output,null,2))
    else printHyper(output)
    if (output.error || output.accounts.some(row=>row.status==='brak_danych')) process.exitCode=1
}

export { watchHyperliquid, stockPerps, marketLeverageSamples, hyperCommand, addressOf, decodePositions, decodeFills, printHyper }
