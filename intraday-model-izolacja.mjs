import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const disabledFeatures = ['shell_tool', 'unified_exec', 'apps', 'plugins', 'multi_agent', 'multi_agent_v2',
    'view_image', 'browser_use', 'browser_use_external', 'computer_use', 'hooks', 'memories',
    'external_agent_memory_import', 'skill_search', 'skill_mcp_dependency_install', 'tool_suggest',
    'tool_search', 'code_mode_host', 'code_mode', 'js_repl', 'request_permissions_tool',
    'image_generation', 'sleep_tool', 'goals', 'workspace_dependencies']

function modelError(code, message) {
    return Object.assign(new Error(message), { code })
}

export function parseIsolatedOutput(stdout) {
    let rows
    try { rows = stdout.split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line)) }
    catch { throw modelError('invalid-response', 'Nieprawidłowy strumień odpowiedzi modelu.') }
    const began = rows.findIndex(row => row.type === 'turn.started')
    if (began < 0) throw modelError('invalid-response', 'Model nie rozpoczął odpowiedzi.')
    if (rows.some((row, index) => {
        if (row.type?.startsWith('tool.')) return true
        if (!row.type?.startsWith('item.') || ['agent_message', 'reasoning'].includes(row.item?.type)) return false
        // Codex CLI reports that the Code Mode host is disabled before the turn.
        const disabledHost = index < began && row.type === 'item.completed' && row.item?.type === 'error' &&
            row.item.message?.startsWith('Code Mode is unavailable because code-mode host is disabled.')
        return !disabledHost
    })) throw modelError('tool-use', 'Odpowiedź zawiera zdarzenie spoza izolowanej rozmowy.')
    const reply = rows.findLast(row => row.type === 'item.completed' && row.item?.type === 'agent_message')?.item?.text
    if (!rows.some(row => row.type === 'turn.completed') || typeof reply !== 'string') {
        throw modelError('invalid-response', 'Model nie zwrócił zakończonej odpowiedzi.')
    }
    const text = reply.trim().replace(/^\x60\x60\x60(?:json)?\s*/i, '').replace(/\s*\x60\x60\x60$/, '')
    try { return { reply: JSON.parse(text), thread: rows.find(row => row.type === 'thread.started')?.thread_id ?? null } }
    catch { throw modelError('invalid-response', 'Model nie zwrócił prawidłowego JSON.') }
}

export async function invokeIsolatedModel({ model, reasoningEffort, prompt, timeout = 145_000 }) {
    const cwd = await mkdtemp(join(tmpdir(), 'paper-model-'))
    const args = ['--ask-for-approval', 'never', 'exec', '--ephemeral', '--ignore-user-config', '--ignore-rules',
        '--skip-git-repo-check', '--sandbox', 'read-only', '--json', '-m', model,
        '-c', 'model_reasoning_effort="' + reasoningEffort + '"', '-c', 'web_search="disabled"',
        '-c', 'mcp_servers={}', '-c', 'project_doc_max_bytes=0',
        ...disabledFeatures.flatMap(name => ['--disable', name]), '-']
    return new Promise((resolve, reject) => {
        const child = spawn(process.env.CODEX_APP_RUNTIME_CLI_PATH || 'codex', args,
            { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
        const fail = (code, message) => reject(modelError(code, model + ' · ' + message))
        const timer = setTimeout(() => {
            child.kill()
            fail('timeout', 'minął czas na decyzję.')
        }, timeout)
        let output = '', diagnostic = ''
        child.stdout.setEncoding('utf8').on('data', chunk => {
            if (output.length > 2_000_000) return
            output += chunk
            if (output.length > 2_000_000) {
                child.kill()
                fail('invalid-response', 'przekroczono rozmiar odpowiedzi.')
            }
        })
        child.stderr.setEncoding('utf8').on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-1500) })
        child.stdin.on('error', () => {})
        child.on('error', error => {
            clearTimeout(timer)
            fail('model-error', error.message)
        })
        child.on('close', async code => {
            clearTimeout(timer)
            try { await rm(cwd, { recursive: true, force: true, maxRetries: 2 }) }
            catch (error) { return fail('model-error', 'nie udało się zamknąć katalogu izolacji (' + error.code + ').') }
            if (code !== 0) {
                fail('model-error', diagnostic.trim().split(/\r?\n/).at(-1) || 'zakończono kodem ' + code)
                return
            }
            try { resolve({ model, reasoningEffort, ...parseIsolatedOutput(output) }) }
            catch (error) { fail(error.code, error.message) }
        })
        child.stdin.end(prompt)
    })
}
