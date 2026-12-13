import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { arenaNew, arenaStart, arenaStop, frozenName, loadState, readEvents } from './arena.mjs'
import { provisionRetailArena } from './detal-arena.mjs'
import { isWeekday, regularOpen } from './sesje.mjs'

const now = new Date('2026-11-22T16:00:00Z')
const calendar = { openDay: isWeekday, reviewStart: day => regularOpen(day) - 30 * 60_000, firstDay: '2026-11-23' }
const options = { now, calendar, runner: async () => 'atrapa runnera' }
const profile = 'intraday-detal-profil.mjs'
const copied = ['arena.mjs', 'detal-arena.mjs', 'intraday-engine.mjs', 'sesje.mjs', 'kierunek.mjs', 'warianty.mjs', 'widok.html', profile]
const folderOf = (root, id) => join(root, 'warianty', 'wariant-' + id)

function fixture(context) {
    const root = mkdtempSync(join(tmpdir(), 'papier-detal-arena-'))
    context.after(() => {
        assert.equal(dirname(resolve(root)), resolve(tmpdir()))
        rmSync(root, { recursive: true, force: true })
    })
    for (const name of copied) copyFileSync(fileURLToPath(new URL(name, import.meta.url)), join(root, name))
    return root
}

test('zamraża obie kopie dla tej samej sesji, zmienia tylko profil i daje ten sam stan po powtórzeniu', async context => {
    const root = fixture(context)
    const calls = []
    const result = await provisionRetailArena(root, { ...options, runner: async folder => calls.push(folder) })
    assert.deepEqual(result.map(({ version, started }) => [version.id, version.startDay, started]),
        [['detal-dane', '2026-11-23', true], ['detal-reakcje', '2026-11-23', true]])
    assert.equal(frozenName(profile), true)
    const modes = { 'detal-dane': 'dane', 'detal-reakcje': 'reakcje' }
    for (const { version } of result) {
        assert.ok(version.frozen[profile])
        assert.notEqual(version.frozen[profile], version.mainAtStart[profile])
        for (const name of copied.filter(name => name !== profile)) assert.equal(version.frozen[name], version.mainAtStart[name])
        const file = pathToFileURL(join(root, version.folder, profile))
        assert.equal((await import(file.href)).retailMode, modes[version.id])
    }
    assert.equal((await import(pathToFileURL(join(root, profile)).href)).retailMode, 'kontrola')
    const events = readEvents(root), state = loadState(root)
    assert.deepEqual((await provisionRetailArena(root, options)).map(row => row.started), [false, false])
    assert.deepEqual(readEvents(root), events)
    assert.deepEqual(loadState(root), state)
    assert.deepEqual(calls, Object.keys(modes).map(id => folderOf(root, id)))
})

test('drugi proces czeka na zwolnienie blokady, a po zabiciu właściciela można wznowić setup', async context => {
    const root = fixture(context)
    const script = `
        import { provisionRetailArena } from ${JSON.stringify(new URL('./detal-arena.mjs', import.meta.url).href)}
        import { isWeekday, regularOpen } from ${JSON.stringify(new URL('./sesje.mjs', import.meta.url).href)}
        const calendar = { openDay: isWeekday, reviewStart: day => regularOpen(day) - 30 * 60_000, firstDay: '2026-11-23' }
        await provisionRetailArena(process.argv[1], { now: new Date('2026-11-22T16:00:00Z'), calendar,
            runner: () => new Promise(() => process.send('zamrożony')) })
    `
    const owner = spawn(process.execPath, ['--input-type=module', '--eval', script, root],
        { stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true })
    const exited = once(owner, 'exit')
    try {
        const [message] = await Promise.race([once(owner, 'message'), exited.then(() => [])])
        assert.equal(message, 'zamrożony')
        await assert.rejects(() => provisionRetailArena(root, options), { code: 'ARENA_BUSY' })
    } finally {
        owner.kill('SIGKILL')
        await exited
    }
    assert.deepEqual((await provisionRetailArena(root, options)).map(row => row.started), [false, true])
    assert.equal(readEvents(root).filter(event => event.type === 'start').length, 2)
})

test('wznawia po zapisaniu pierwszego startu oraz po zatrzymaniu na propozycji', async context => {
    const root = fixture(context)
    await assert.rejects(() => provisionRetailArena(root, { ...options, runner: async () => { throw new Error('przerwane uruchomienie') } }), /przerwane uruchomienie/)
    assert.equal(loadState(root).versions['detal-dane'].status, 'aktywny')
    await assert.rejects(() => provisionRetailArena(root, { ...options, calendar: { ...calendar, openDay: () => false } }), /najbliższej sesji/)
    assert.equal(loadState(root).versions['detal-reakcje'].status, 'zaproponowany')
    assert.deepEqual((await provisionRetailArena(root, options)).map(row => row.started), [false, true])
    assert.deepEqual(readEvents(root).filter(event => event.type === 'start').map(event => event.id), ['detal-dane', 'detal-reakcje'])
})

test('obce ID, osierocony folder i zmieniona kopia zostają bez zmian', async context => {
    const occupied = fixture(context)
    await arenaNew(occupied, 'detal-reakcje', 'Inna hipoteza', 'Inna zmiana')
    const registered = readEvents(occupied)
    await assert.rejects(() => provisionRetailArena(occupied, options), /detal-reakcje jest już zajęty/)
    assert.deepEqual(readEvents(occupied), registered)

    const orphaned = fixture(context)
    const folder = folderOf(orphaned, 'detal-reakcje')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, profile), '// obcy plik\n')
    await assert.rejects(() => provisionRetailArena(orphaned, options), /detal-reakcje jest już zajęty/)
    assert.equal(readFileSync(join(folder, profile), 'utf8'), '// obcy plik\n')
    assert.deepEqual(loadState(orphaned).versions, {})

    const modified = fixture(context)
    await assert.rejects(() => provisionRetailArena(modified, { ...options, calendar: { ...calendar, openDay: () => false } }), /najbliższej sesji/)
    const changed = join(folderOf(modified, 'detal-dane'), 'widok.html')
    writeFileSync(changed, 'Inny szablon\n')
    await assert.rejects(() => provisionRetailArena(modified, options), /różni się.*widok\.html/)
    assert.equal(readFileSync(changed, 'utf8'), 'Inny szablon\n')
    assert.equal(loadState(modified).versions['detal-dane'].status, 'zaproponowany')
})

test('przy zbyt małej liczbie miejsc nie rozpoczyna żadnego ramienia', async context => {
    const root = fixture(context)
    for (const id of ['a', 'b']) {
        await arenaNew(root, id, 'Hipoteza ' + id, 'Zmiana')
        await arenaStart(root, id, options)
    }
    const events = readEvents(root), state = loadState(root)
    await assert.rejects(() => provisionRetailArena(root, options), /1 wolnych miejsc.*2/)
    assert.deepEqual(readEvents(root), events)
    assert.deepEqual(loadState(root), state)
    arenaStop(root, 'b', 'Zwolnione miejsce testowe')
    assert.equal((await provisionRetailArena(root, options)).length, 2)
})
