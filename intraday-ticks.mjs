import decode from './kurs-tick-codec.js'

export function watchTicks(symbols, onTick) {
    const wanted = new Set(symbols)
    let active = true, socket, reconnect
    function open() {
        if (!active) return
        socket = new WebSocket('wss://streamer.finance.yahoo.com/?version=2')
        socket.onopen = () => socket.send(JSON.stringify({ subscribe: [...wanted] }))
        socket.onmessage = event => {
            let tick
            try {
                const payload = JSON.parse(event.data)
                if (payload.type !== 'pricing') return
                tick = decode(payload.message)
            } catch { return }
            if (wanted.has(tick.symbol)) onTick(tick)
        }
        socket.onclose = () => {
            if (active) reconnect = setTimeout(open, 5000)
        }
    }
    open()
    return () => {
        active = false
        clearTimeout(reconnect)
        socket?.close()
    }
}
