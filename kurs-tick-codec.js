function decode(message) {
    const bytes = Uint8Array.from(atob(message), ch => ch.charCodeAt(0))
    const view = new DataView(bytes.buffer)
    let cursor = 0
    function varint() {
        let number = 0, shift = 1
        for (let i = 0; i < 10 && cursor < bytes.length; i++) {
            const byte = bytes[cursor++]
            number += (byte & 127) * shift
            if (byte < 128) return number
            shift *= 128
        }
        throw Error('Niepełna wiadomość kursowa')
    }
    const tick = {}
    while (cursor < bytes.length) {
        const key = varint(), field = key >>> 3, wire = key & 7
        if (wire === 2) {
            const length = varint()
            if (field === 1) tick.symbol = new TextDecoder().decode(bytes.subarray(cursor, cursor + length))
            cursor += length
        } else if (wire === 5) {
            if (field === 2) tick.price = view.getFloat32(cursor, true)
            cursor += 4
        } else if (wire === 0) {
            const value = varint()
            if (field === 3) tick.at = Math.floor(value / 2)
        } else if (wire === 1) cursor += 8
        else throw Error('Nieobsługiwane pole kursu')
    }
    return tick
}

if (typeof module === 'object') module.exports = decode
else globalThis.decodePaperStockTick = decode
