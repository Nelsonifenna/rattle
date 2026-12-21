import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { digest, files, json, modelKey, readLock, save } from '../../src/proof.ts'
import { type Run } from './failures.ts'

const body = 'model/src/lib.rt'
const lock = 'toolchain.lock.json'

// The driver asks Bazel for its version after taking the private snapshot
export function checkRegister(project: string, run: Run) {
    const tools = mkdtempSync(join(project, '../edit during check '))
    const path = join(project, 'verification', body)
    const original = readFileSync(path)
    writeFileSync(
        join(tools, 'bazel'),
        `#!/bin/sh
set -eu
if [ "$1" = --version ]; then
    printf '\n// Changed during the build\n' >> "$REGISTER_MODEL"
fi
exec "$PINNED_BAZEL" "$@"
`,
        { mode: 0o700 }
    )
    try {
        const report = run(project, ['check'], 0, {
            ...process.env,
            PATH: tools + ':' + process.env.PATH,
            REGISTER_MODEL: path,
            PINNED_BAZEL: execFileSync('which', ['bazel'], { encoding: 'utf8' }).trim()
        })
        assert.notDeepEqual(readFileSync(path), original)
        const dir = join(project, '.rattle-tolk/runs', report.runId)
        const v = join(dir, 'verification')
        const names = files(v, [lock])
        const pin = readLock(join(v, lock))
        assert.deepEqual(names, Object.keys(pin.definitions).sort())
        assert.deepEqual(readFileSync(join(v, body)), original)
        assert.equal(modelKey(v, names, pin), report.model.key)
        const r = run(project, ['replay', join(dir, 'bundle.json'), '--case', 'public-register'], 0)
        assert.equal(r.traceCheck, 'matched')
        return report
    } finally {
        writeFileSync(path, original)
        rmSync(tools, { recursive: true, force: true })
    }
}

export function registerReplay(project: string, run: Run, report: any) {
    const dir = mkdtempSync(join(project, '../register replay '))
    cpSync(join(project, '.rattle-tolk/runs', report.runId), dir, { recursive: true })
    const index = join(dir, 'bundle.json')
    const original = readFileSync(index)
    const replay = (code: number) => run(project, ['replay', index, '--case', 'public-register'], code)
    function restore() {
        const r = replay(report.error ? 4 : 0)
        assert.equal(r.traceCheck, report.traceCheck)
        assert.deepEqual(r.error, report.error)
        assert.deepEqual(r.versions, report.versions)
        assert.equal(r.sources, report.sources)
    }
    function edit(name: string, mutate?: (s: string) => string) {
        const path = join(dir, name)
        const saved = readFileSync(path, 'utf8')
        const b = json(index)
        const row = b.inventory.findIndex((x: any) => x.path === name)
        assert(row >= 0)
        if (mutate) {
            const changed = mutate(saved)
            assert.notEqual(changed, saved)
            writeFileSync(path, changed)
            Object.assign(b.inventory[row], { size: Buffer.byteLength(changed), sha256: digest(path) })
        } else {
            rmSync(path)
            b.inventory.splice(row, 1)
        }
        save(index, b)
        assert.equal(replay(5).error.code, 'BUNDLE_INTEGRITY', name)
        writeFileSync(path, saved)
        writeFileSync(index, original)
        restore()
    }
    function changeReport(change: (r: any) => void) {
        edit('report.json', (text) => {
            const r = JSON.parse(text)
            change(r)
            return JSON.stringify(r)
        })
    }
    restore()
    if (!report.error) {
        for (const tool of ['acton', 'tolk', 'bazel', 'node'])
            changeReport((r) => (r.versions[tool] = tool === 'node' ? 'v25.0.0' : '9.9.9'))
        changeReport((r) => (r.sources = '0'.repeat(64)))
        changeReport((r) => (r.command = r.command === 'check' ? 'test' : 'check'))
    }
    edit('verification/model/proofs/Lib.antt')
    edit('verification/' + body, (s) => s.replace('p == 0 || n == 0', 'p == 0 && n == 0'))
    rmSync(dir, { recursive: true, force: true })
}
