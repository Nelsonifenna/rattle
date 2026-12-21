import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { lockWorkspace } from '../src/proof.ts'
import { ToolError } from '../src/types.ts'

test('An interrupted verifier releases the workspace after its build exits', async (t) => {
    const work = mkdtempSync(join(tmpdir(), 'tolk lease '))
    t.after(() => rmSync(work, { recursive: true, force: true }))
    mkdirSync(join(work, '.busy'))
    const fd = lockWorkspace(work)
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
        stdio: ['ignore', 'ignore', 'ignore', fd]
    })
    const busy = () =>
        assert.throws(
            () => lockWorkspace(work),
            (e: unknown) =>
                e instanceof ToolError && e.code === 'BAZEL_BUSY' && e.details.path === join(work, '.lock')
        )
    try {
        await once(child, 'spawn')
        busy()
        closeSync(fd)
        busy()
    } finally {
        const exit = once(child, 'exit')
        child.kill('SIGKILL')
        await exit
    }
    closeSync(lockWorkspace(work))
})

test('A missing flock executable leaves the proof inconclusive', (t) => {
    const work = mkdtempSync(join(tmpdir(), 'tolk lease '))
    t.after(() => rmSync(work, { recursive: true, force: true }))
    const path = process.env.PATH
    try {
        process.env.PATH = work
        assert.throws(
            () => lockWorkspace(work),
            (e: unknown) => e instanceof ToolError && e.code === 'LOCK_FAILED' && e.exit === 5
        )
    } finally {
        process.env.PATH = path
    }
})
