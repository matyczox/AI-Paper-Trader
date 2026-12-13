import { download } from './papier.mjs'
import { cik } from './zrodla.mjs'

const secIdentity = 'AI-Paper-Trader/1.0 (local market research)'

// Czasy ISO (acceptanceDateTime) zgłoszeń 8-K z punktem 2.02 (wyniki finansowe) z SEC submissions.
// null = "nie wiadomo": brak CIK, emitent bez 8-K (np. NBIS składa 6-K) lub błąd sieci i formatu.
export async function earningsReleases(symbol, now) {
    try {
        const id = cik[symbol]
        if (!id) return null
        const data = JSON.parse(await download('https://data.sec.gov/submissions/CIK' + id + '.json',
            { agent: secIdentity, maxBuffer: 14_000_000 }))
        if (data.cik && Number(data.cik) !== Number(id)) return null
        const recent = data.filings?.recent
        if (!Array.isArray(recent?.form) || !Array.isArray(recent.acceptanceDateTime) || !Array.isArray(recent.items)) return null
        // Emitent, który nie składa 8-K, nie ma tej listy.
        if (!recent.form.some(form => form === '8-K')) return null
        const times = recent.form.flatMap((form, i) => {
            if (form !== '8-K') return []
            const items = String(recent.items?.[i] ?? '').split(',').map(item => item.trim())
            const accepted = Date.parse(recent.acceptanceDateTime[i])
            return items.includes('2.02') && Number.isFinite(accepted) && accepted <= +now ?
                [new Date(accepted).toISOString()] : []
        })
        return times.sort()
    } catch {
        return null
    }
}
