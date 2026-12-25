import { spawnSync } from 'node:child_process'
import {
    closeSync,
    copyFileSync,
    existsSync,
    lstatSync,
    mkdirSync,
    mkdtempSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { canonical } from './abi.ts'
import { base, compiler, digest, lockWorkspace, save, sha } from './proof.ts'
import { ToolError } from './types.ts'
import { local } from './snapshot-input.ts'
import { developmentModel } from './snapshot-model.ts'
import type { Snapshot } from './snapshot-types.ts'

type Model = ReturnType<typeof developmentModel>
export type RuleCheck = { definition: string; spec: string; proof: string }

// Cover the complete adapter so that a dead call or a shadowed name cannot establish a connection
export function adapter(name: string) {
    return `#![dialect(Rust)]

#[unconfined]
fn main() -> u8 {
    let mut args = std::env::args().skip(1);
    let x = args.next().unwrap().parse::<u32>().unwrap();
    let y = args.next().unwrap().parse::<u32>().unwrap();
    let result = rule::${name}(x, y);
    println!("{}", result);
    0
}
`
}

const target = `load("@rattle//bazel:rules.bzl", "rattle_library")

rattle_library(name = "rule")
`

function checkLibrary(project: string, dir: string) {
    const tool = compiler(project)
    const work = join(homedir(), '.cache', 'rattle-tolk', tool.revision)
    mkdirSync(work, { recursive: true, mode: 0o700 })
    const fd = lockWorkspace(work)
    let pkg: string | undefined
    try {
        const source = join(work, '.rattle')
        if (!existsSync(source)) symlinkSync(tool.root, source)
        if (realpathSync(source) !== tool.root) throw new ToolError(5, 'RULE_TOOLCHAIN', source)
        for (const [file, original] of [
            ['MODULE.bazel', join(base, 'fixtures/MODULE.bazel')],
            ['MODULE.bazel.lock', join(tool.root, 'rattle/MODULE.bazel.lock')]
        ]) {
            const dest = join(work, file)
            if (!existsSync(dest)) copyFileSync(original, dest)
            if (!lstatSync(dest).isFile() || digest(dest) !== digest(original))
                throw new ToolError(5, 'RULE_TOOLCHAIN', file)
        }
        const version = spawnSync('bazel', ['--version'], { cwd: work, encoding: 'utf8' })
        if (version.status !== 0 || version.stdout.trim() !== 'bazel 9.3.1')
            throw new ToolError(5, 'BAZEL_VERSION', 'Expected Bazel 9.3.1')
        pkg = mkdtempSync(join(work, 'snapshot_rule_'))
        const label = basename(pkg)
        writeFileSync(join(pkg, 'BUILD.bazel'), target)
        for (const [input, path] of [
            ['lib.rt', 'src'],
            ['Spec.antt', 'specs'],
            ['Proof.antt', 'proofs']
        ]) {
            mkdirSync(join(pkg, path))
            copyFileSync(join(dir, input), join(pkg, path, path === 'src' ? 'lib.rt' : 'Lib.antt'))
        }
        const run = spawnSync(
            'bazel',
            [
                '--batch',
                '--ignore_all_rc_files',
                'build',
                '--define',
                'checked=off',
                '--jobs=1',
                '//' + label + ':rule'
            ],
            {
                cwd: work,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'pipe', fd],
                timeout: 3600000,
                maxBuffer: 32 << 20,
                env: { ...process.env, ANTT_CACHE_DIR: join(work, 'bazel-antt-cache') }
            }
        )
        if (run.error || run.status !== 0) {
            const output = (run.stdout ?? '') + (run.stderr ?? '')
            const rejected = run.status === 1 && /has goals/.test(output) && /goal /.test(output)
            throw new ToolError(
                rejected ? 3 : 5,
                rejected ? 'RULE_REJECTED' : 'RULE_CHECK_FAILED',
                (run.error?.message ?? output).slice(-1800)
            )
        }
        for (const ext of ['theorem', 'typing']) {
            const file = join(work, 'bazel-bin', label, 'rule.' + ext)
            if (!readFileSync(file).length) throw new ToolError(5, 'RULE_ARTIFACT', ext)
            copyFileSync(file, join(dir, 'rule.' + ext))
        }
    } finally {
        if (pkg) rmSync(pkg, { recursive: true, force: true })
        closeSync(fd)
    }
}

function receipt(dir: string, name: string, model: Model) {
    const source = readFileSync(join(dir, 'main.rt'), 'utf8')
    const body = readFileSync(join(dir, 'lib.rt'), 'utf8')
    const declaration = `#[total]
pub fn ${name}(x: u32, y: u32) -> u64
    ensures { result ≡ specs.${name} x y }
{`
    if (source !== adapter(name) || !body.startsWith(declaration))
        return {
            connection: 'unknown' as const,
            definition: name,
            executable: model.executable,
            reason: 'No matching direct call and contract'
        }
    if (model.source !== sha(source) || model.rule !== sha(body))
        throw new ToolError(5, 'RULE_INTEGRITY', 'Compiled inputs')
    const inputs = {
        rule: sha(body),
        spec: digest(join(dir, 'Spec.antt')),
        proof: digest(join(dir, 'Proof.antt')),
        target: sha(target)
    }
    return {
        connection: 'direct-adapter' as const,
        verification: 'checked' as const,
        definition: name,
        callSite: 'main.rt:8',
        arguments: ['x: u32', 'y: u32'],
        preconditions: ['two decimal u32 arguments'],
        assertion: 'result ≡ specs.' + name + ' x y',
        inputs,
        bazel: '9.3.1',
        theorem: digest(join(dir, 'rule.theorem')),
        typing: digest(join(dir, 'rule.typing')),
        compiler: model.compiler,
        revision: model.revision,
        adapter: sha(source),
        executable: model.executable,
        trusted: [
            'Rattle compiler and source tree',
            'Bazel',
            'argument decoder',
            'direct call adapter',
            'AnTT checker'
        ]
    }
}

export function buildModel(
    project: string,
    root: string,
    cache: string,
    spec: { model: string; rule?: string; ruleCheck?: RuleCheck }
) {
    const main = local(root, spec.model)
    const rule = spec.rule ? local(root, spec.rule) : undefined
    const executable = join(cache, 'oracle')
    if (!spec.ruleCheck || !rule) return { model: developmentModel(project, executable, main, rule) }
    const { definition, spec: specPath, proof } = spec.ruleCheck
    const copy = (path: string, file: string) => {
        const dest = join(cache, file)
        copyFileSync(path, dest)
        return dest
    }
    const model = developmentModel(project, executable, copy(main, 'main.rt'), copy(rule, 'lib.rt'))
    copy(local(root, specPath, 5), 'Spec.antt')
    copy(local(root, proof, 5), 'Proof.antt')
    // Unrecognized wrappers can still be compared, with no attributed theorem
    if (model.source === sha(adapter(definition))) checkLibrary(project, cache)
    const checked = receipt(cache, definition, model)
    save(join(cache, 'rule.json'), checked)
    return { model, ruleReceipt: digest(join(cache, 'rule.json')) }
}

export function ruleEvidence(root: string, cache: string, spec: Snapshot, model: Model, expected?: string) {
    if (!spec.ruleCheck && !expected) return
    const stale = (): never => {
        throw new ToolError(5, 'RULE_INTEGRITY', 'Stale rule receipt')
    }
    if (!spec.ruleCheck || !expected || !spec.rule || !spec.model) return stale()
    const { definition, spec: specPath, proof } = spec.ruleCheck
    if (digest(local(root, spec.model, 5)) !== model.source) stale()
    const path = join(cache, 'rule.json')
    if (digest(path) !== expected) stale()
    const checked = receipt(cache, definition, model)
    if (canonical(checked) !== canonical(JSON.parse(readFileSync(path, 'utf8')))) stale()
    if (checked.connection === 'direct-adapter') {
        for (const [input, hash] of [
            [spec.rule, checked.inputs.rule],
            [specPath, checked.inputs.spec],
            [proof, checked.inputs.proof]
        ])
            if (digest(local(root, input, 5)) !== hash) stale()
    }
    return checked
}
