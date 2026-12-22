import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execute, maxWorkers } from '../host.mjs'
import { build, run, sha } from '../driver.mjs'

test('Run the shared memory diagnostic and check the interpreter digest', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'threads-'))
    try {
        const source = Buffer.from(
            '#![dialect(Rust)]\n' +
                readFileSync(new URL('../vendor/diagnostic/threads/main.rs', import.meta.url))
        )
        assert.throws(() => build(source, dir), /Unsupported source/)
        const report = build(source, dir, 'threads')
        await assert.rejects(run(source, dir), /Unsupported imports/)
        const result = await run(source, dir, 'threads')
        assert.equal(result.reason, 'return')
        assert.equal(result.code, 0)
        // The diagnostic spawns over 30 jobs, including six concurrent threads
        const second = await execute(readFileSync(join(dir, 'program.wasm')), report.limits, true)
        assert.equal(second.reason, 'return')
        assert.deepEqual(second.stdout, result.stdout)
        assert.ok(second.workersStarted > 0 && second.workersStarted < maxWorkers)
        assert.equal(sha(result.stdout), '5f5e6e05de907b3e331b041a0eb3a5915424062e304c97d9ac19f6a1af657523')
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test('Join nested workers and stop the process on a child abort', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nested-'))
    try {
        for (const [body, reason] of [
            ['42u32', 'return'],
            ['panic!("child")', 'user-abort']
        ]) {
            const source = Buffer.from(`#![dialect(Rust)]
use std::thread;

fn main() {
    let outer = thread::spawn(|| {
        let inner = thread::spawn(|| -> u32 { ${body} });
        inner.join().unwrap()
    });
    println!("{}", outer.join().unwrap());
}`)
            build(source, dir, 'threads')
            const result = await run(source, dir, 'threads')
            assert.equal(result.reason, reason)
            if (reason === 'return') assert.equal(result.stdout.toString(), '42\n')
        }
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})

test('Stop a guest that exceeds the worker limit', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'worker-limit-'))
    try {
        const source = Buffer.from(`#![dialect(Rust)]
use std::thread;

fn main() {
    let mut workers = Vec::new();
    for _ in 0..17 {
        workers.push(thread::spawn(|| -> u32 { loop {} }));
    }
    for worker in workers {
        println!("{}", worker.join().unwrap());
    }
}`)
        build(source, dir, 'threads')
        const result = await run(source, dir, 'threads')
        assert.equal(result.reason, 'worker-limit')
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
})
