import { closeSync } from 'node:fs'
import { homedir } from 'node:os'
import { lockWorkspace } from '../../src/proof.ts'
import { actionGraph, inspectGraph } from '../../src/graph.ts'
import assert from 'node:assert/strict'
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { files, json, save, treeDigest } from '../../src/proof.ts'
import type { Run } from './failures.ts'
import { prependRootFields } from './json.ts'

export function authorFiles(project: string) {
    return treeDigest(project, files(project, ['.rattle-tolk', 'verification', 'rattle-tolk.json']))
}
export function imported(project: string, work: string, run: Run) {
    const dst = join(work, 'imported')
    cpSync(project, dst, {
        recursive: true,
        filter: (f) => !['.rattle-tolk', 'verification', 'rattle-tolk.json'].includes(f.split('/').at(-1)!)
    })
    const path = join(dst, 'Acton.toml')
    const before = authorFiles(dst)
    const raw = readFileSync(path, 'utf8')
    writeFileSync(path, raw + '\n[scripts]\nlaunch = "unused"\n')
    assert.equal(run(dst, ['init', '.'], 2).error.code, 'ACTON_HOOK')
    assert(!files(dst).includes('rattle-tolk.json'))
    writeFileSync(path, raw)
    run(dst, ['init', '.'])
    const first = treeDigest(dst, files(dst))
    run(dst, ['init', '.'])
    assert.equal(treeDigest(dst, files(dst)), first)
    assert.equal(authorFiles(dst), before)
    const m = json(join(project, 'rattle-tolk.json'))
    delete m.roles.r
    m.cases = m.cases.slice(0, 1)
    m.routes = []
    save(join(dst, 'rattle-tolk.json'), m)
    assert.deepEqual(Object.keys(run(dst, ['build']).code), ['Counter'])
    assert.equal(authorFiles(dst), before)
    return { authorFiles: before, selected: ['Counter'], repeatedImport: first }
}

export function scopeControls(pair: string, run: Run) {
    const dir = join(pair, 'verification')
    const path = join(dir, 'obligations.json'),
        lock = join(dir, 'toolchain.lock.json')
    const raw = readFileSync(path),
        pinned = readFileSync(lock)
    const outcomes: Record<string, string> = {}
    run(pair, ['doctor'])
    const prose = json(path)
    prose.properties[0].statement += ' The inputs include a sender address'
    save(path, prose)
    try {
        assert.equal(run(pair, ['doctor'], 3).error.code, 'LOCK_DRIFT')
    } finally {
        writeFileSync(path, raw)
    }
    for (const name of [
        'P3/Counter',
        'P3/Relay',
        'P6/Counter',
        'P6/Relay',
        'unknown',
        'duplicate',
        'key',
        'target'
    ]) {
        const r = json(path)
        if (name === 'duplicate') r.properties.push(r.properties[0])
        else if (name === 'target') r.properties[0].definition = 'forward'
        else if (name === 'unknown') r.properties[0].typo = true
        else r.properties = r.properties.filter((p: any) => p.id + '/' + p.contract !== name)
        if (name === 'key') writeFileSync(path, prependRootFields(raw.toString(), '"schema":1'))
        else save(path, r)
        try {
            for (const cmd of [['lock', '--update'], ['doctor']]) {
                const result = run(pair, cmd, 3)
                assert.equal(result.error.code, 'PROOF_INPUT')
                assert(!result.error.message.includes('CI lock'))
                outcomes[name] = result.error.code
            }
            assert.deepEqual(readFileSync(lock), pinned)
        } finally {
            writeFileSync(path, raw)
        }
        run(pair, ['doctor'])
    }
    const hidden = join(dir, 'model/specs/Hidden.antt')
    writeFileSync(hidden, '-- Unlisted model input\n')
    try {
        assert.equal(run(pair, ['prove'], 3).error.code, 'PROOF_INPUT')
    } finally {
        rmSync(hidden)
    }
    run(pair, ['doctor'])
    return outcomes
}

export function graphControls(revision: string, expected: unknown) {
    const work = join(homedir(), '.cache', 'rattle-tolk', revision)
    const fd = lockWorkspace(work)
    try {
        const graph = actionGraph(work, fd)
        const verify = () => inspectGraph(graph, ['model', 'relay'])
        assert.deepEqual(verify(), expected)
        const target = graph.targets.find((t) => t.label === '//relay:relay')!
        const theorem = graph.actions.find((a) => a.targetId === target.id && a.mnemonic === 'RattleTheorem')!
        for (const arg of ['--unproved', '--axiom']) {
            theorem.arguments.push(arg)
            assert.throws(verify, { exit: 3, code: 'PROOF_INPUT' })
            theorem.arguments.pop()
            assert.deepEqual(verify(), expected)
        }
        const original = graph.actions
        for (const step of ['RattleTyping', 'RattleVerdict', 'RattlePublish']) {
            graph.actions = original.filter((a) => a.mnemonic !== step)
            assert.throws(verify, { exit: 3, code: 'PROOF_INPUT' })
            graph.actions = original
            assert.deepEqual(verify(), expected)
        }
    } finally {
        closeSync(fd)
    }
}
