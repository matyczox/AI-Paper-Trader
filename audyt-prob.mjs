import { createHash } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { cost, json, path, save } from './papier.mjs'
import { trialSpecFor } from './proby.mjs'

const file = 'proby-hashe.json'
const dependencies = ['proby.mjs', 'badanie.mjs', 'sesje.mjs', 'papier.mjs', 'splity.mjs', 'wyniki.mjs', 'kierunek.mjs']
const sha = text => createHash('sha256').update(text).digest('hex')

function auditTrail() {
    if (!existsSync(path(file))) return []
    const events = json(path(file))
    let parent = null
    if (!Array.isArray(events)) throw new Error('Niepoprawny format łańcucha prób.')
    for (const { hash, ...event } of events) {
        if (event.previous !== parent || sha(JSON.stringify(event)) !== hash) {
            throw new Error('Uszkodzony łańcuch SHA-256 prób papierowych.')
        }
        parent = hash
    }
    return events
}

function recordTrialRun(events, book, trials, at) {
    const files = Object.fromEntries(dependencies.map(name => [name, sha(readFileSync(path(name)))]))
    const version = { ...trialSpecFor(book), fee: cost, files, codeHash: sha(JSON.stringify(files)) }
    const previous = events.at(-1)
    const executions = trials ? trials.opportunities.filter(row => row.entry).map(row => ({
        symbol: row.symbol, signal: row.date, direction: row.direction, actions: row.actions ?? null, entry: row.entry, exit: row.exit ?? null, filter: row.filter,
        referenceOnly: row.referenceOnly, beta63: row.beta63 ?? null, excess: row.excess ?? null,
        frozen: row.frozen ?? false, spansEarnings: row.spansEarnings ?? null,
    })) : previous?.state.executions ?? []
    const state = { version, book, executions }
    if (previous && JSON.stringify(previous.state) === JSON.stringify(state)) return previous
    const event = { at, previous: previous?.hash ?? null, state }
    const record = { ...event, hash: sha(JSON.stringify(event)) }
    save(file, JSON.stringify([...events, record], null, 2) + '\n')
    return record
}

export { auditTrail, recordTrialRun }
