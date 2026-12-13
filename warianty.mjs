import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const syntax = 'Składnia: papier wariant lista | papier wariant nowy ID "hipoteza" [bazowy]'
const validName = /^[a-z0-9][a-z0-9-]{0,47}$/
export const configs = new Set(['papier.cmd', 'OCENIAJACY.md', 'widok.html', 'jak-to-dziala.html',
    'x-obserwowane.json', 'hiper-obserwowane.json', 'substack-obserwowane.json'])
const sha256 = contents => createHash('sha256').update(contents).digest('hex')
const projectFolder = dirname(fileURLToPath(import.meta.url))
const readJson = file => JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''))

function readVariant(folder) {
    return { ...readJson(join(folder, 'wariant.json')), folder, hasTrial: existsSync(join(folder, 'proby.json')) }
}

// Kopia aplikacji (pliki .mjs i konfiguracja) do <root>/wariant-<id>. Używane przez `wariant nowy` i `arena nowy`.
// manifest: dodatkowe pola wariant.json; extraFiles: dodatkowe pliki kopiowane ze źródła (np. analiza.json).
export function copyVariant({ root, source, id, hypothesis, parent = null, manifest = {}, extraFiles = [] }) {
    if (!validName.test(id ?? '')) throw new Error('ID: do 48 małych liter, cyfr i myślników.')
    const target = join(root, 'wariant-' + id)
    if (existsSync(target)) throw new Error('Wariant już istnieje: ' + id)
    const files = readdirSync(source, { withFileTypes: true })
        .filter(entry => entry.isFile() && (entry.name.endsWith('.mjs') || configs.has(entry.name)))
        .map(entry => entry.name).sort()
    mkdirSync(root, { recursive: true })
    const staging = mkdtempSync(join(root, '.kopia-'))
    try {
        const hashes = Object.fromEntries(files.map(name => {
            const destination = join(staging, name)
            copyFileSync(join(source, name), destination)
            return [name, sha256(readFileSync(destination))]
        }))
        for (const name of extraFiles) if (existsSync(join(source, name))) copyFileSync(join(source, name), join(staging, name))
        const data = { id, hypothesis: hypothesis.trim(), parent, createdAt: new Date().toISOString(),
            initialFiles: hashes, ...manifest }
        writeFileSync(join(staging, 'wariant.json'), JSON.stringify(data, null, 2) + '\n', 'utf8')
        renameSync(staging, target)
    } finally {
        if (dirname(resolve(staging)) === resolve(root)) rmSync(staging, { recursive: true, force: true })
    }
    return target
}

export function variantCommand([action, ...args]) {
    const root = resolve(projectFolder, 'warianty')
    if (action === 'lista' && !args.length) {
        const variants = existsSync(root) ? readdirSync(root, { withFileTypes: true })
            .filter(entry => entry.isDirectory() && entry.name.startsWith('wariant-'))
            .map(entry => join(root, entry.name)).filter(folder => existsSync(join(folder, 'wariant.json')))
            .map(readVariant) : []
        console.log(JSON.stringify(variants, null, 2))
        return
    }
    const [id, hypothesis, parent] = args
    if (action !== 'nowy' || args.length < 2 || args.length > 3 ||
        !validName.test(id ?? '') || !hypothesis?.trim() || (parent !== undefined && !validName.test(parent))) {
        throw new Error(syntax + ' · ID: do 48 małych liter, cyfr i myślników.')
    }
    const source = parent ? join(root, 'wariant-' + parent) : projectFolder
    if (parent) readVariant(source)
    const target = copyVariant({ root, source, id, hypothesis, parent: parent ?? null })
    console.log(JSON.stringify(readVariant(target), null, 2))
}
