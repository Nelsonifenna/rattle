import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { ToolError } from './types.ts'

type Graph = {
    targets: { id: number; label: string; ruleClassId: number }[]
    ruleClasses: { id: number; name: string }[]
    pathFragments: { id: number; label: string; parentId?: number }[]
    artifacts: { id: number; pathFragmentId: number }[]
    depSetOfFiles: { id: number; directArtifactIds?: number[]; transitiveDepSetIds?: number[] }[]
    actions: {
        targetId: number
        mnemonic: string
        inputDepSetIds: number[]
        outputIds: number[]
        arguments: string[]
    }[]
}

function reject(message: string): never {
    throw new ToolError(3, 'PROOF_INPUT', message)
}

export function inspectGraph(graph: Graph, libs: string[]) {
    const fragments = new Map(graph.pathFragments.map((p) => [p.id, p]))
    function path(id: number): string {
        const part = fragments.get(id) ?? reject('Unknown action path')
        return (part.parentId ? path(part.parentId) + '/' : '') + part.label
    }
    const artifacts = new Map(graph.artifacts.map((a) => [a.id, path(a.pathFragmentId)]))
    const sets = new Map(graph.depSetOfFiles.map((s) => [s.id, s]))
    const modules = ['generated', ...libs]
    const threads: Record<string, number> = {}
    const evidence: string[][] = []
    function check(label: string, step: string, output: string, required: string[]) {
        const target = graph.targets.find((t) => t.label === label)
        if (
            !target ||
            graph.ruleClasses.find((c) => c.id === target.ruleClassId)?.name !==
                (label === '//:oracle' ? '_binary' : '_library')
        )
            reject('Missing checked target ' + label)
        const matches = graph.actions.filter(
            (a) => a.targetId === target.id && a.mnemonic === 'Rattle' + step
        )
        if (matches.length !== 1) reject('Missing or ambiguous action ' + label + ' ' + step)
        const action = matches[0]
        const args = action.arguments
        const files = new Set<string>()
        const seen = new Set<number>()
        function collect(id: number) {
            if (seen.has(id)) return
            seen.add(id)
            const s = sets.get(id) ?? reject('Unknown input group')
            for (const f of s.directArtifactIds ?? [])
                files.add(artifacts.get(f) ?? reject('Unknown action input'))
            for (const child of s.transitiveDepSetIds ?? []) collect(child)
        }
        action.inputDepSetIds.forEach(collect)
        const dest = artifacts.get(action.outputIds[0]) ?? reject('Missing proof output')
        const prefix = dest.slice(0, -output.length)
        if (!/^bazel-out\/[^/]+\/bin\/$/.test(prefix) || !dest.endsWith(output))
            reject('Unexpected output ' + dest)
        for (const f of required)
            if (!files.has(f) && !files.has(prefix + f)) reject('Missing input ' + f + ' for ' + label)
        if (step === 'Publish') {
            if (args.at(-2) !== prefix + 'oracle.verdict' || args.at(-1) !== dest)
                reject('Unverified executable')
        } else {
            const count = Number(args[args.indexOf('--threads') + 1])
            if (
                !Number.isInteger(count) ||
                count <= 0 ||
                !args.includes('--checked-logic') ||
                args.some((x) => /^--(?:axiom|unproved|skip)(?:=|$)/.test(x)) ||
                args[1] !== step.toLowerCase() ||
                args[args.indexOf('--output') + 1] !== dest
            )
                reject('Unexpected proof flags for ' + label)
            threads[label + ' ' + step] = count
            for (const f of required.filter((f) => f.endsWith('.antt')))
                if (!args.includes('Lib.antt=' + f)) reject('Missing proof argument ' + f)
        }
        evidence.push([label, step, ...args])
    }
    for (const m of modules) {
        const label = '//' + m + ':' + m,
            name = m + '/' + m
        const src = m + '/src/lib.rt'
        check(label, 'Contracts', name + '.contracts', [
            src,
            ...(m === 'generated' ? [] : [m + '/specs/Lib.antt'])
        ])
        check(label, 'Theorem', name + '.theorem', [
            src,
            name + '.contracts',
            ...(m === 'generated' ? [] : [m + '/proofs/Lib.antt'])
        ])
        check(label, 'Typing', name + '.typing', [name + '.theorem'])
    }
    check('//:oracle', 'Theorem', 'oracle.theorem', [
        'src/main.rt',
        ...modules.map((m) => m + '/' + m + '.contracts')
    ])
    check('//:oracle', 'Verdict', 'oracle.verdict', [
        'oracle.rtb',
        'oracle.theorem',
        ...modules.flatMap((m) => [m + '/' + m + '.typing', m + '/' + m + '.rtb'])
    ])
    check('//:oracle', 'Publish', 'oracle', ['oracle.verdict'])
    return { modules, threads, actions: createHash('sha256').update(JSON.stringify(evidence)).digest('hex') }
}

export function actionGraph(cwd: string, lockFd: number): Graph {
    const r = spawnSync(
        'bazel',
        [
            '--batch',
            '--ignore_all_rc_files',
            'aquery',
            '--define',
            'checked=off',
            '--output=jsonproto',
            'deps(//:oracle)'
        ],
        {
            cwd,
            encoding: 'utf8',
            timeout: 120000,
            maxBuffer: 32 << 20,
            stdio: ['ignore', 'pipe', 'pipe', lockFd]
        }
    )
    if (r.error || r.status !== 0)
        throw new ToolError(5, 'BAZEL_GRAPH', 'Unable to inspect proof actions', {
            status: r.status,
            signal: r.signal
        })
    return JSON.parse(r.stdout)
}
