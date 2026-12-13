import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, lstatSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { arenaNew, arenaStart, counters, frozenSet, hashFiles, labels, loadState, protocol } from './arena.mjs'
import { configs } from './warianty.mjs'

const profileFile = 'intraday-detal-profil.mjs'
const profileSource = mode => `export const retailMode = '${mode}'\n`
const profileHash = mode => createHash('sha256').update(profileSource(mode)).digest('hex')
const variants = [
    { id: 'detal-dane', mode: 'dane', hypothesis: 'Rzeczywiste dane o detalu poprawiają przewidywanie zachowania MU wobec SMH w pierwszej godzinie sesji.' },
    { id: 'detal-reakcje', mode: 'reakcje', hypothesis: 'Scenariusze reakcji grup wraz z rzeczywistymi danymi o detalu poprawiają przewidywanie zachowania MU wobec SMH w pierwszej godzinie sesji.' },
].map(variant => ({ ...variant, change: `${profileFile} · ${variant.mode} · próba detalu v1` }))

function inspect(root, state, variant) {
    const { id, mode, hypothesis, change } = variant
    const folder = join(root, 'warianty', 'wariant-' + id)
    const version = state.versions[id]
    const conflict = () => new Error('ID lub folder ' + id + ' jest już zajęty przez inną konfigurację Areny.')
    if (!version) {
        if (existsSync(folder)) throw conflict()
        return { ...variant, folder, version: null }
    }
    if (version.id !== id || version.hypothesis !== hypothesis || version.change !== change || version.ownData !== false ||
        typeof version.folder !== 'string' || resolve(root, version.folder) !== folder) throw conflict()
    if (version.status === 'zaproponowany') {
        const file = join(folder, 'wariant.json')
        if (!existsSync(file) || !lstatSync(folder).isDirectory() || !lstatSync(file).isFile()) throw conflict()
        const manifest = JSON.parse(readFileSync(file, 'utf8'))
        if (manifest.id !== id || manifest.hypothesis !== hypothesis || manifest.change !== change || manifest.arena !== true ||
            manifest.ownData !== false || typeof manifest.sharedData !== 'string' || resolve(folder, manifest.sharedData) !== root ||
            manifest.parent !== state.main.id) throw conflict()
        return { ...variant, folder, version, manifest }
    }
    if (!Object.hasOwn(labels, version.status) || (version.startedAt && version.frozen?.[profileFile] !== profileHash(mode))) throw conflict()
    return { ...variant, folder, version }
}

function verifyCopy(plan, baseHashes) {
    const expected = { ...baseHashes }
    const entries = frozenSet(plan.folder).filter(name => name !== 'wariant.json')
    const current = hashFiles(plan.folder, [...new Set([...Object.keys(expected), ...entries])])
    if (current[profileFile] === profileHash(plan.mode)) expected[profileFile] = current[profileFile]
    const differences = Object.keys(current).filter(name => current[name] !== expected[name] ||
        plan.manifest.initialFiles?.[name] !== baseHashes[name])
    if (differences.length) throw new Error('Kopia ' + plan.id + ' różni się od wersji głównej: ' + differences.join(', ') + '.')
    if (!lstatSync(join(plan.folder, profileFile)).isFile()) throw new Error('Profil ' + plan.id + ' musi być zwykłym plikiem.')
}

function setProfile(plan) {
    const file = join(plan.folder, profileFile), source = profileSource(plan.mode)
    if (readFileSync(file, 'utf8') === source) return
    const temporary = join(plan.folder, '.' + profileFile + '.' + randomUUID() + '.tmp')
    try {
        writeFileSync(temporary, source, { flag: 'wx' })
        renameSync(temporary, file)
    } finally {
        rmSync(temporary, { force: true })
    }
}

async function lockSetup(root) {
    const key = process.platform === 'win32' ? root.toLowerCase() : root
    const hash = createHash('sha256').update(key).digest('hex')
    const name = 'papier-arena-detal-' + hash.slice(0, 32)
    // Windows pipes and Linux abstract sockets disappear with the owning process.
    const address = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : process.platform === 'linux' ? '\0' + name :
        { host: '127.0.0.1', port: 49152 + (Number.parseInt(hash.slice(0, 4), 16) % 16384) }
    const lock = createServer(socket => socket.destroy())
    try {
        await once(lock.listen(address), 'listening')
    } catch (error) {
        if (error.code === 'EADDRINUSE') throw Object.assign(new Error('Inne polecenie zapisuje stan Areny.'), { code: 'ARENA_BUSY' })
        throw error
    }
    return lock
}

export async function withArenaMutation(directory, task) {
    const root = realpathSync(directory)
    const lock = await lockSetup(root)
    try {
        return await task(root)
    } finally {
        await new Promise((done, fail) => lock.close(error => error ? fail(error) : done()))
    }
}

export async function provisionRetailArena(directory, { now = new Date(), calendar, runner } = {}) {
    return withArenaMutation(directory, async root => {
        if (existsSync(join(root, 'wariant.json'))) throw new Error('Polecenie uruchom w głównym katalogu Areny.')
        const state = loadState(root)
        const plans = variants.map(variant => inspect(root, state, variant))
        const pending = plans.filter(plan => !plan.version || plan.version.status === 'zaproponowany')
        if (!pending.length) return plans.map(({ version }) => ({ version, started: false }))
        const available = protocol.maxActive - counters(state).active
        if (pending.length > available) throw new Error('Arena ma ' + available + ' wolnych miejsc. Do ukończenia konfiguracji potrzeba ' + pending.length + '.')

        const base = resolve(root, state.main.folder)
        const copied = frozenSet(base).filter(name => name.endsWith('.mjs') || configs.has(name))
        const baseHashes = hashFiles(base, copied)
        if (baseHashes[profileFile] !== profileHash('kontrola')) throw new Error('Wersja główna musi mieć domyślny profil kontroli próby detalu.')
        for (const plan of plans) {
            if (plan.manifest) verifyCopy(plan, baseHashes)
            if (plan.version?.status === 'aktywny' && copied.some(name => plan.version.mainAtStart?.[name] !== baseHashes[name])) {
                throw new Error('Kod wersji głównej zmienił się od startu ' + plan.id + '.')
            }
        }

        const results = []
        for (const plan of plans) {
            if (!pending.includes(plan)) {
                results.push({ version: plan.version, started: false })
                continue
            }
            let ready = plan
            if (!plan.version) {
                await arenaNew(root, plan.id, plan.hypothesis, plan.change)
                ready = inspect(root, loadState(root), plan)
                verifyCopy(ready, baseHashes)
            }
            setProfile(ready)
            const result = await arenaStart(root, plan.id, { now, calendar, runner })
            results.push({ ...result, started: true })
        }
        return results
    })
}

export async function retailArenaCommand(args, root) {
    if (args.length) throw new Error('Składnia: papier arena detal')
    for (const { version, started, runner } of await provisionRetailArena(root)) {
        console.log(version.id + ' · ' + (started ? 'zamrożony' : labels[version.status]) +
            (version.startDay ? ' · pierwsza sesja ' + version.startDay : ''))
        if (runner) console.log(runner)
    }
}
