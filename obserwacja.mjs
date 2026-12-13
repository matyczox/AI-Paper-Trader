export const companies = Object.freeze({
    AVGO: { name: 'Broadcom' },
    GOOGL: { name: 'Alphabet (Google)', headline: /\b(?:Alphabet|Google|Gemini|Waymo)\b/i,
        issuer: 'https://abc.xyz/investor/' },
    GEV: { name: 'GE Vernova', headline: /\bGE Vernova\b/i,
        issuer: 'https://www.gevernova.com/investors' },
    '005930.KS': { name: 'Samsung Electronics', currency: 'KRW', headline: /\bSamsung\b/i,
        issuer: 'https://www.samsung.com/global/ir/' },
    '000660.KS': { name: 'SK hynix', currency: 'KRW', headline: /\b(?:SK[\s-]*hynix|hynix)\b/i,
        issuer: 'https://www.skhynix.com/ir/' },
    VRT: { name: 'Vertiv', headline: /\bVertiv\b/i,
        issuer: 'https://investors.vertiv.com/' },
})

export const kospiSymbol = '^KS11'
export const instruments = Object.freeze({
    ...companies,
    [kospiSymbol]: { name: 'KOSPI', currency: 'KRW', unit: 'pkt' },
})
