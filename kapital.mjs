import { parseXml, child, textOf } from './substack.mjs'

const magnitude = value => typeof value === 'string' && value.trim() !== '' &&
    Number.isFinite(Number(value.trim().replace(/[$, %]/g, ''))) ? Number(value.trim().replace(/[$, %]/g, '')) : null
const dateOnly = /^\d{4}-\d{2}-\d{2}$/
const at = (node, ...names) => names.reduce((parent, name) => parent ? child(parent, name.toLowerCase()) : null, node)
const content = (node, ...names) => {
    const found = at(node, ...names)
    return found ? textOf(found).trim() : null
}
const children = (node, name) => node?.children.filter(item => item.name === name.toLowerCase()) ?? []

function ownershipIndex(id, recent, now, secUrl) {
    const dated = recent.form.flatMap((form, i) => {
        if (!/^4(?:\/A)?$|^(?:SC|SCHEDULE) 13[DG](?:\/A)?$/i.test(form)) return []
        const acceptedAt = recent.acceptanceDateTime[i]
        const age = +now - Date.parse(acceptedAt)
        if (!(age >= 0 && age <= 90 * 86_400_000)) return []
        const accession = recent.accessionNumber[i]
        if (!/^\d{10}-\d{2}-\d{6}$/.test(accession)) return []
        const file = recent.primaryDocument?.[i]?.split('/').at(-1)
        return [{ form, acceptedAt, accession, url: secUrl(id, accession),
            xml: /^[a-z\d_.-]+\.xml$/i.test(file ?? '') ? secUrl(id, accession, file) : null }]
    }).sort((a, b) => Date.parse(b.acceptedAt) - Date.parse(a.acceptedAt))
    return { candidates: { form4: dated.filter(row => /^4/.test(row.form)).length,
        stakes: dated.filter(row => !/^4/.test(row.form)).length },
        form4: dated.filter(row => /^4/.test(row.form)).slice(0, 3),
        stakes: dated.filter(row => !/^4/.test(row.form)).slice(0, 2) }
}

function decodeForm4(xml, symbol, filing) {
    const document = at(parseXml(xml), 'ownershipDocument')
    const ticker = content(document, 'issuer', 'issuerTradingSymbol')?.toUpperCase()
    const sameIssuer = ticker === symbol || (symbol === 'GOOGL' && ticker === 'GOOG')
    if (!sameIssuer) throw new Error('Formularz 4 nie potwierdza emitenta')
    const plan = content(document, 'aff10b5One')
    const owners = children(document, 'reportingOwner').map(row => ({
        name: content(row, 'reportingOwnerId', 'rptOwnerName'),
        title: content(row, 'reportingOwnerRelationship', 'officerTitle'),
    })).filter(row => row.name)
    return children(at(document, 'nonDerivativeTable'), 'nonDerivativeTransaction').flatMap(row => {
        const code = content(row, 'transactionCoding', 'transactionCode')
        const direction = content(row, 'transactionAmounts', 'transactionAcquiredDisposedCode', 'value')
        const tradeDate = content(row, 'transactionDate', 'value')
        const shares = magnitude(content(row, 'transactionAmounts', 'transactionShares', 'value'))
        const price = magnitude(content(row, 'transactionAmounts', 'transactionPricePerShare', 'value'))
        if (!['P', 'S'].includes(code) || direction !== (code === 'P' ? 'A' : 'D') || !dateOnly.test(tradeDate ?? '') ||
            tradeDate > filing.acceptedAt.slice(0, 10) || !(shares > 0)) return []
        return [{ code, tradeDate, security: content(row, 'securityTitle', 'value'), shares, price,
            transactionValue: price === null ? null : shares * price, owners,
            directOwnership: content(row, 'ownershipNature', 'directOrIndirectOwnership', 'value'),
            plan10b5: /^(true|1)$/i.test(plan ?? '') ? true : /^(false|0)$/i.test(plan ?? '') ? false : null }]
    })
}

function decodeStake(xml) {
    const document = at(parseXml(xml), 'edgarSubmission')
    const form = at(document, 'formData')
    if (!form) throw new Error('Brak struktury dokumentu udziałowego')
    const header = at(form, 'coverPageHeader')
    const owners = children(at(form, 'coverPageReporters'), 'reportingPersonDetail').map(row => {
        const ownership = at(row, 'amountBeneficiallyOwned') ?? row
        const rawPercent = content(ownership, 'classPercent') ?? content(row, 'percentOfClass')
        return { name: content(row, 'reportingPersonName'),
            shares: magnitude(content(ownership, 'aggregateAmountOwned') ?? content(row, 'aggregateAmountOwned')),
            percent: magnitude(rawPercent) }
    }).filter(row => row.name)
    return { security: content(header, 'securitiesClassTitle') ?? content(header, 'titleOfClassOfSecurities'),
        eventDate: content(header, 'eventDateRequiresFilingThisStatement'), owners }
}

async function ownershipEvidence(symbol, index, load) {
    if (!index) return null
    const read = async (rows, decode) => Promise.all(rows.map(async ({ xml, ...filing }) => {
        if (!xml) return { ...filing, status: 'dostępny indeks zgłoszenia' }
        try {
            return { ...filing, status: 'odczyt XML', details: decode(await load(xml), filing) }
        } catch {
            return { ...filing, status: 'dostępny indeks zgłoszenia, brak odczytu XML' }
        }
    }))
    const [insiders, largeHolders] = await Promise.all([
        read(index.form4, (xml, filing) => decodeForm4(xml, symbol, filing)),
        read(index.stakes, decodeStake),
    ])
    return { periodDays: 90, coverage: index.candidates, insiders, largeHolders,
        method: 'Formularz 4 pokazuje kody P i S dla papierów niepochodnych. Daty transakcji i publikacji są osobne. Zgłoszenia 13D/G opisują ujawnione duże udziały. Zmianę pozycji ustala się przez porównanie dokumentów.' }
}

function nasdaqDate(input) {
    const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(input ?? '')
    if (!match) return null
    const date = [match[3], match[1].padStart(2, '0'), match[2].padStart(2, '0')].join('-')
    return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date ? date : null
}

async function exchangeActivity(symbol, now, load) {
    const origin = 'https://www.nasdaq.com'
    const stock = origin + '/market-activity/stocks/' + symbol.toLowerCase()
    const within = (date, days) => date && +now - Date.parse(date) >= 0 && +now - Date.parse(date) <= days * 86_400_000
    const page = (url, fallback) => /^\/market-activity\/[\w/.-]+$/.test(url ?? '') ? origin + url : fallback
    const fetchRows = async (endpoint, section, select, decode) => {
        const source = stock + '/' + section
        try {
            const response = JSON.parse(await load('https://api.nasdaq.com/api/company/' + encodeURIComponent(symbol) +
                '/' + endpoint + '?limit=12&offset=0'))
            const rows = select(response.data)
            if (response.status?.rCode !== 200 || !Array.isArray(rows)) throw new Error('Brak czytelnej tabeli Nasdaq')
            return { source, items: rows.flatMap(row => decode(row, source)).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8) }
        } catch {
            return { source, status: 'brak odczytu Nasdaq', items: [] }
        }
    }
    const [insiders, funds] = await Promise.all([
        fetchRows('insider-trades', 'insider-activity', data => data?.transactionTable?.table?.rows, (row, source) => {
            const date = nasdaqDate(row.lastDate)
            const action = row.transactionType?.trim()
            const shares = magnitude(row.sharesTraded)
            if (!within(date, 90) || !row.insider || !(shares > 0) ||
                !/^(?:Automatic )?(?:Buy|Purchase|Sell|Sale)$/i.test(action ?? '')) return []
            return [{ name: row.insider, relation: row.relation, date, action, shares, price: magnitude(row.lastPrice),
                ownership: row.ownType, url: page(row.url, source) }]
        }),
        fetchRows('institutional-holdings', 'institutional-holdings', data => data?.holdingsTransactions?.table?.rows, (row, source) => {
            const date = nasdaqDate(row.date)
            const shares = magnitude(row.sharesHeld)
            const change = magnitude(row.sharesChange)
            if (!within(date, 190) || !row.ownerName || shares === null || change === null) return []
            return [{ name: row.ownerName, date, shares, sharesChange: change, newPosition: row.sharesChangePCT === 'New',
                url: page(row.url, source) }]
        }),
    ])
    return { observedAt: new Date().toISOString(), insiders, funds,
        method: 'Nasdaq Market Activity. Insider: dzień transakcji z tabeli. Fundusz: dzień stanu pozycji i zgłoszona zmiana liczby akcji. Obserwacja zawiera datę pobrania, bez czasu publikacji poszczególnych wierszy.' }
}

const balanceTags = {
    cash: ['CashAndCashEquivalentsAtCarryingValue', 'CashAndCashEquivalents'],
    equity: ['StockholdersEquity', 'StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest',
        'EquityAttributableToOwnersOfParent', 'Equity'],
    totalDebt: ['DebtAndCapitalLeaseObligations', 'DebtAndFinanceLeaseObligations'],
    currentDebt: ['DebtCurrent', 'LongTermDebtAndFinanceLeaseObligationsCurrent',
        'LongTermDebtAndCapitalLeaseObligationsCurrent', 'LongTermDebtCurrent', 'BorrowingsCurrent'],
    noncurrentDebt: ['DebtNoncurrent', 'LongTermDebtAndFinanceLeaseObligationsNoncurrent',
        'LongTermDebtAndCapitalLeaseObligationsNoncurrent', 'LongTermDebtNoncurrent', 'BorrowingsNoncurrent'],
    shortBorrowing: ['ShortTermBorrowings', 'ShortTermDebtCurrent'],
}

function balanceLeverage(data, date, link) {
    const candidates = Object.fromEntries(Object.entries(balanceTags).map(([label, options]) => [label, options.flatMap(tag =>
        ['us-gaap', 'ifrs-full'].flatMap(schema => (data[schema]?.[tag]?.units?.USD ?? []).flatMap(row =>
            !row.start && /^(10-Q|10-K|20-F|40-F|6-K)(\/A)?$/.test(row.form) &&
            row.filed <= date && row.end <= date && Number.isFinite(row.val) && row.accn ?
                [{ end: row.end, filed: row.filed, accession: row.accn, form: row.form, tag, value: row.val }] : [])))]))
    const newest = [...candidates.cash, ...candidates.equity].sort((a, b) =>
        b.end.localeCompare(a.end) || b.filed.localeCompare(a.filed))[0]
    if (!newest) return null
    const values = Object.fromEntries(Object.entries(candidates).map(([name, rows]) => [
        name, rows.find(row => row.accession === newest.accession && row.end === newest.end) ?? null,
    ]))
    const { cash, equity, totalDebt, currentDebt, noncurrentDebt, shortBorrowing } = values
    const extraBorrowing = currentDebt?.tag === 'LongTermDebtCurrent' ? shortBorrowing?.value ?? 0 : 0
    const debt = totalDebt?.value ?? (currentDebt && noncurrentDebt ? currentDebt.value + noncurrentDebt.value + extraBorrowing : null)
    return { periodEnd: newest.end, filed: newest.filed, source: link(newest.accession), values,
        reportedDebt: debt, netDebt: debt !== null && cash ? debt - cash.value : null,
        debtToEquity: debt !== null && equity?.value > 0 ? debt / equity.value : null,
        method: totalDebt ? 'Raportowany dług i leasing finansowy' : 'Suma ujawnionych pasujących składników długu z tego samego raportu' }
}

export { ownershipIndex, ownershipEvidence, balanceLeverage, exchangeActivity }
