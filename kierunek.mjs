// Parameters used in the directional paper trial and its historical comparison.
const borrowRate = 0.03
const sides = ['long', 'short']

function breakoutSide(close, priorHigh, priorLow, sectorChange, requireSector = false) {
    if (close > priorHigh && (!requireSector || sectorChange > 0)) return 'long'
    if (close < priorLow && (!requireSector || sectorChange < 0)) return 'short'
    return null
}

function fillPrice(price, side, phase, fee) {
    const buying = (side === 'long') === (phase === 'entry')
    return price * (buying ? 1 + fee : 1 - fee)
}

function borrowFraction(entryDay, exitDay) {
    const days = (Date.parse(exitDay) - Date.parse(entryDay)) / 86_400_000 + 1
    return borrowRate * Math.max(1, days) / 365
}

function directionalReturn(side, open, close, fee, dividend = 0, borrow = 0) {
    const entry = fillPrice(open, side, 'entry', fee)
    const exit = fillPrice(close, side, 'exit', fee)
    return side === 'short' ? (entry - exit - dividend) / open - borrow : (exit + dividend) / entry - 1
}

export { borrowRate, sides, breakoutSide, fillPrice, borrowFraction, directionalReturn }
