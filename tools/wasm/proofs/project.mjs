import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync as read, realpathSync, writeFileSync, mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { sha } from '../driver.mjs'

export const root = existsSync(join(import.meta.dirname, '../support'))
    ? resolve(import.meta.dirname, '../support/tools/wasm/proofs')
    : import.meta.dirname
export const checker = resolve(root, '../../../antt/target/debug/antt')

function manifest(path) {
    return JSON.parse(read(join(path, 'antt-project.json')))
}

// Check the dependencies of this application. Other projects shipped
// with AnTT, such as classical analysis, have their own assumptions.
export function applicationProject(path) {
    const native = ['nat', 'char', 'string']
    const mounts = { RattleWasmOutput: realpathSync(path) }
    for (const [name, dir] of Object.entries(manifest(path).mounts)) mounts[name] = realpathSync(resolve(path, dir))
    for (const [name, dir] of Object.entries(mounts)) {
        const dependency = manifest(dir)
        assert.equal(dependency.name, name, 'Unexpected AnTT project ' + name)
        assert.deepEqual(dependency.axioms ?? [], [], 'Expected no axioms in ' + name)
        for (const ext of dependency['native-extensions'] ?? [])
            assert.ok(native.includes(ext), 'Unexpected native extension in ' + name)
        for (const [key, file] of Object.entries(dependency.mounts ?? {}))
            assert.equal(realpathSync(resolve(dir, file)), mounts[key], 'Conflicting AnTT mount for ' + key)
    }
    return { name: 'Application', mounts, 'native-extensions': native }
}

function sources(text, claim, kit) {
    const files = {}
    if (kit !== undefined) files['Kit.antt'] = kit
    if (claim !== undefined) files['Proof.antt'] = text
    files['Lib.antt'] = claim ?? text
    return { project: applicationProject(join(root, 'output')), files }
}

function writeProject(dir, { project, files }) {
    const options = { flag: 'wx', mode: 0o600 }
    mkdirSync(join(dir, 'src'), { mode: 0o700 })
    writeFileSync(join(dir, 'antt-project.json'), JSON.stringify(project, null, 2) + '\n', options)
    for (const [name, source] of Object.entries(files))
        writeFileSync(join(dir, 'src', name), source, options)
}

export function emitProject(dir, application) {
    mkdirSync(dir, { mode: 0o700 })
    writeProject(dir, application)
}

// Replaying a full MIR execution also checks the initial memory of
// the application and its libraries. Allow for that work on one core.
const replayLimit = 1_200_000_000

function check(application, stepLimit, exhaustive = false) {
    const dir = mkdtempSync(join(tmpdir(), 'rattle-entry-'))
    try {
        writeProject(dir, application)
        const kit = application.files['Kit.antt'] !== undefined
        const limits = stepLimit === undefined ? [] : ['--step-limit', String(stepLimit)]
        // One replay can hold the linked library tables and the live
        // source heap. Leave room for the host when checking several.
        let jobs = kit ? ['-j', '1'] : []
        if (exhaustive) {
            const free = process.availableMemory()
            const count = Math.max(1, Math.min(availableParallelism(), 4, Math.floor(free / 2 ** 33)))
            jobs = ['-j', String(count), '--process-memory', 8 * count + 'GiB']
        }
        execFileSync(checker, ['check', '--no-cache', ...jobs, ...limits, 'src'], {
            cwd: dir,
            stdio: 'pipe',
            timeout: exhaustive ? 24 * 60 * 60 * 1000 : stepLimit === replayLimit ? 900000 : kit ? 420000 : 120000
        })
    } catch (error) {
        const diagnostic = [error.stdout, error.stderr]
            .filter(Boolean)
            .map((part) => part.toString())
            .join('\n')
        throw Error(diagnostic || error.message, { cause: error })
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}

export function verifyTerm(text, claim, { kit, stepLimit = kit ? 500_000_000 : undefined } = {}) {
    check(sources(text, claim, kit), stepLimit)
}

export function verifyProject(application, kit, { exhaustive = false, replay = false } = {}) {
    const modules = Object.fromEntries(Object.entries(application.files).map(([name, body]) => [name, sha(body)]))
    if (kit?.expected !== undefined)
        assert.deepEqual(modules, kit.expected, 'Certificate differs from fresh evidence')
    check(application, exhaustive || replay ? replayLimit : kit ? 500_000_000 : undefined, exhaustive)
    return kit?.receipt ? { modules, application } : {}
}

export function verifyLinked(text, claim, kit, options) {
    const application = sources(text, claim, kit?.proof)
    return { obligation: sha(JSON.stringify([text, claim])), ...verifyProject(application, kit, options) }
}
