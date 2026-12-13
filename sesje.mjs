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

// https://www.nyse.com/trade/hours-calendars — regular equity sessions, 2026–2028.
export const usCalendar = {closed:'2026-01-01 2026-01-19 2026-02-16 2026-04-03 2026-05-25 2026-06-19 2026-07-03 2026-09-07 2026-11-26 2026-12-25 2027-01-01 2027-01-18 2027-02-15 2027-03-26 2027-05-31 2027-06-18 2027-07-05 2027-09-06 2027-11-25 2027-12-24 2028-01-17 2028-02-21 2028-04-14 2028-05-29 2028-06-19 2028-07-04 2028-09-04 2028-11-23 2028-12-25'.split(' '), early:'2026-11-27 2026-12-24 2027-11-26 2028-07-03 2028-11-24'.split(' ')}
const earlyUsCloses = new Set(usCalendar.early)
export const isUsSession = day => isWeekday(day) && !usCalendar.closed.includes(day)

function regularClose(day) {
    return regularOpen(day) + (earlyUsCloses.has(day) ? 210 : 390) * 60_000
}

function sessionCutoff(now) {
    // Give the market data feed an hour to settle after the regular close.
    let day = nyDate.format(now)
    const previous = d => new Date(Date.parse(d+'T12:00Z')-86400000).toISOString().slice(0,10)
    if(+now < regularClose(day)+3600000) day=previous(day)
    while(!isUsSession(day)) day=previous(day)
    return day
}

const isWeekday = day => ![0, 6].includes(new Date(day + 'T12:00:00Z').getUTCDay())
const nextDay = day => new Date(Date.parse(day + 'T12:00:00Z') + 86_400_000).toISOString().slice(0, 10)
// Conservative deadline when the data provider has not published the next session.
function nextSession(day) {
    let next = nextDay(day)
    while (!isUsSession(next)) next = nextDay(next)
    return next
}

export { nyDate, regularOpen, regularClose, sessionCutoff, seoulDate, seoulOpen, seoulClose, seoulCutoff, seoulZone, isWeekday, nextDay, nextSession }
