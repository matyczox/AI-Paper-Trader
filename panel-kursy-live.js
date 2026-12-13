(() => {
    const ticks = new Map()
    let socket
    let desired = []
    let subscribed = new Set()
    let reconnect
    let active = true

    function sendSubscriptions() {
        if (socket?.readyState !== WebSocket.OPEN) return
        const add = desired.filter(symbol => !subscribed.has(symbol))
        const remove = [...subscribed].filter(symbol => !desired.includes(symbol))
        if (add.length) socket.send(JSON.stringify({ subscribe: add }))
        if (remove.length) socket.send(JSON.stringify({ unsubscribe: remove }))
        subscribed = new Set(desired)
    }
    function connect() {
        if (!active || !desired.length || (socket && socket.readyState < WebSocket.CLOSING)) return
        subscribed = new Set()
        socket = new WebSocket('wss://streamer.finance.yahoo.com/?version=2')
        socket.onopen = sendSubscriptions
        socket.onmessage = event => {
            try {
                const { type, message } = JSON.parse(event.data)
                if (type !== 'pricing' || !message) return
                const tick = globalThis.decodePaperStockTick(message)
                if (!desired.includes(tick.symbol) || !(tick.price > 0) || !Number.isFinite(tick.at) ||
                    tick.at > Date.now() + 5000 || tick.at < (ticks.get(tick.symbol)?.at ?? 0)) return
                const history = ticks.get(tick.symbol)?.history ?? []
                const last = history.at(-1)
                if (last?.at === tick.at) history[history.length - 1] = { at: tick.at, price: tick.price }
                else history.push({ at: tick.at, price: tick.price })
                if (history.length > 360) history.shift()
                ticks.set(tick.symbol, { ...tick, history })
                window.dispatchEvent(new Event('paper-stock-tick'))
            } catch {}
        }
        socket.onclose = () => {
            if (active && desired.length) reconnect = setTimeout(connect, 5000)
        }
    }
    window.paperStockStream = {
        watch(symbols) {
            desired = [...new Set(symbols)].filter(symbol => /^[A-Z0-9.\-^]{1,14}$/.test(symbol))
            sendSubscriptions()
            if (!reconnect) connect()
        },
        quote(symbol) { return ticks.get(symbol) },
    }
    window.addEventListener('pagehide', () => {
        active = false
        clearTimeout(reconnect)
        reconnect = null
        socket?.close()
    })
    window.addEventListener('pageshow', () => {
        active = true
        connect()
    })
})()
