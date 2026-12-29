import { execFileSync, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { digest, identity, model, read, requireEvidence } from './data.ts'
import type { Request } from './profile.ts'
import type { Capture, ProcessRecord } from './references.ts'

type Repo = { repository: string; revision: string; files: Record<string, string> }
type Sources = {
    schema: string
    repositories: Record<string, Repo>
    vendored: { revision: string; gitBlob: string }
    catalogueVersion: string
    catalogueImplementationRevision: string
    inventorySha256: string
    families: Record<string, number>
    platform: string
    lean: { version: string; leanSha256: string; lakeSha256: string }
    fift: { mode: number; globalVersion: number; referenceBuildSha256: string; mixedBuildSha256: string }
    counter: {
        acton: string
        actonSha256: string
        codeBocSha256: string
        disassemblySha256: string
        testSha256: string
    }
    evidence: Record<string, string>
}
export const lock = read<Sources>(join(model, 'sources.lock.json'))

export function checkEvidence() {
    for (const [path, sha] of Object.entries(lock.evidence))
        requireEvidence(digest(join(model, path)) === sha, 'Changed evidence ' + path)
}

export function checkSources(dir: string) {
    for (const [name, repo] of Object.entries(lock.repositories)) {
        const cwd = join(dir, name)
        const git = (...args: string[]) =>
            execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 30000 }).trim()
        requireEvidence(git('rev-parse', 'HEAD') === repo.revision, name + ' revision')
        requireEvidence(!git('status', '--porcelain', '--untracked-files=no'), name + ' has modified sources')
        for (const [path, expected] of Object.entries(repo.files))
            requireEvidence(digest(join(cwd, path)) === expected, name + '/' + path)
    }
    const header = readFileSync(join(dir, 'ton/common/global-version.h'), 'utf8')
    requireEvidence(
        header.includes('SUPPORTED_VERSION = ' + lock.fift.globalVersion + ';'),
        'TON global version'
    )
}

export function referenceTools(dir: string, localBuildSha256?: string) {
    checkSources(dir)
    requireEvidence(process.platform + '-' + process.arch === lock.platform, 'Reference platform')
    const bin = join(dir, 'lean-' + lock.lean.version + '-linux/bin')
    const lake = join(bin, 'lake')
    const fift = join(dir, 'build/crypto/fift')
    const paths = { lean: digest(join(bin, 'lean')), lake: digest(lake), fift: digest(fift) }
    requireEvidence(
        paths.lean === lock.lean.leanSha256 && paths.lake === lock.lean.lakeSha256,
        'Lean toolchain digest'
    )
    requireEvidence(paths.fift === (localBuildSha256 ?? lock.fift.referenceBuildSha256), 'Fift binary digest')
    return {
        paths,
        checkout: join(dir, 'tvm-lean'),
        lake,
        bin,
        fift,
        lib: join(dir, 'ton/crypto/fift/lib'),
        adapter: join(model, 'reference/lean/Runner.lean')
    }
}

export const referenceTimeoutMs = 60000
export function runReferences(tools: ReturnType<typeof referenceTools>, input: Request): Capture {
    const stack = input.stack.map((v) => ('int' in v ? v.int : 'N'))
    const execute = (command: string, args: string[]): ProcessRecord => {
        const p = spawnSync(command, args, {
            cwd: tools.checkout,
            encoding: 'utf8',
            timeout: referenceTimeoutMs,
            maxBuffer: 2 ** 20,
            env: { PATH: tools.bin + ':/usr/bin:/bin', LANG: 'C.UTF-8', HOME: process.env.HOME }
        })
        return {
            status: p.status,
            signal: p.signal,
            stdout: p.stdout ?? '',
            stderr: p.stderr ?? '',
            ...(p.error ? { error: p.error.message } : {})
        }
    }
    const lean = execute(tools.lake, [
        'env',
        'lean',
        '--run',
        tools.adapter,
        Buffer.from(input.codeBocHex, 'hex').toString('base64'),
        input.gasLimit,
        String(input.fuel),
        ...stack
    ])
    const fift = execute(tools.fift, [
        '-I' + tools.lib,
        '-s',
        'oracle/fif/ton_oracle_runvm.fif',
        input.codeBocHex,
        'GAS',
        input.gasLimit,
        ...stack
    ])
    return { inputSha256: identity(input), lean, fift }
}
