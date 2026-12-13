const zone = 'America/New_York'
const nyDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
})
const nyTime = new Intl.DateTimeFormat('en-GB', {
    timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})
const seoulZone = 'Asia/Seoul'
const seoulDate = new Intl.DateTimeFormat('en-CA', {
    timeZone: seoulZone, year: 'numeric', month: '2-digit', day: '2-digit',
})
const seoulTime = new Intl.DateTimeFormat('en-GB', {
    timeZone: seoulZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function seoulCutoff(now) {
    // KRX closes at 15:30 local time. Allow an hour for the daily bar to settle.
    return seoulTime.format(now) >= '16:30' ? seoulDate.format(now) :
        seoulDate.format(new Date(+now - 86_400_000))
}

function seoulOpen(day) {
    return Date.parse(day + 'T09:00:00+09:00')
}

function seoulClose(day) {
    return Date.parse(day + 'T15:30:00+09:00')
}

function regularOpen(day) {
    const noon = Date.parse(day + 'T12:00:00Z')
    const [hour, minute] = nyTime.format(noon).split(':').map(Number)
    return noon + (9 * 60 + 30 - hour * 60 - minute) * 60_000
}

const earlyUsCloses = new Set(['2026-11-27', '2026-12-24'])

function regularClose(day) {
    return regularOpen(day) + (earlyUsCloses.has(day) ? 210 : 390) * 60_000
}

function sessionCutoff(now) {
    // Give the market data feed an hour to settle after the regular close.
    return nyTime.format(now) >= '17:00' ? nyDate.format(now) :
        nyDate.format(new Date(+now - 86_400_000))
}

const isWeekday = day => ![0, 6].includes(new Date(day + 'T12:00:00Z').getUTCDay())
const nextDay = day => new Date(Date.parse(day + 'T12:00:00Z') + 86_400_000).toISOString().slice(0, 10)
// Conservative deadline when the data provider has not published the next session.
function nextSession(day) {
    let next = nextDay(day)
    while (!isWeekday(next)) next = nextDay(next)
    return next
}

export { nyDate, regularOpen, regularClose, sessionCutoff, seoulDate, seoulOpen, seoulClose, seoulCutoff, seoulZone, isWeekday, nextDay, nextSession }
