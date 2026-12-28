import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { sources, tree } from './consumer.ts'
import { canonical, digest, requireEvidence, root } from './data.ts'
import { assumptions, type Checkers } from './proof.ts'
import { coverageFile } from './inventory.ts'
import { checkEvidence } from './sources.ts'

const profilePaths = ['tvm-model/profiles', 'tvm-model/CLAIM.md', 'spec/tvm.spec.md']
const producerPaths = [
    'tools/tvm',
    'tools/tolk/src/json.ts',
    'tvm-model/fixtures',
    'tvm-model/schemas',
    'tvm-model/reference',
    'tvm-model/origins.json',
    'tvm-model/deltas.json',
    'tvm-model/sources.lock.json',
    ...profilePaths
]
const dependencyPaths = [
    ...producerPaths,
    'tvm-model/coverage.json',
    'tvm-model/antt',
    'tvm-model/consumer',
    'antt'
]

// A remote-tracking main is a required local trust anchor. No receipt
// may supply its own base, ref name, project path or substitute library.
export function reviewedRevision(recorded?: string, preflight = false) {
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_NO_REPLACE_OBJECTS: '1' }
    for (const key of [
        'GIT_DIR',
        'GIT_WORK_TREE',
        'GIT_INDEX_FILE',
        'GIT_COMMON_DIR',
        'GIT_OBJECT_DIRECTORY'
    ])
        delete env[key]
    const git = (...args: string[]) =>
        execFileSync('git', args, {
            cwd: root,
            encoding: 'utf8',
            timeout: 120000,
            env,
            stdio: ['ignore', 'pipe', 'pipe']
        }).trim()
    return checkHistory(git, recorded, preflight)
}

export function checkHistory(git: (...args: string[]) => string, recorded?: string, preflight = false) {
    const head = git('rev-parse', '--verify', 'HEAD')
    requireEvidence(
        /^[a-f0-9]{40}$/.test(head) && !git('status', '--porcelain', '--untracked-files=normal'),
        'Qualification requires a clean checkout'
    )
    const revision = recorded ?? head
    requireEvidence(/^[a-f0-9]{40}$/.test(revision), 'Invalid recorded revision')
    if (!preflight) {
        const main = git('rev-parse', '--verify', 'refs/remotes/origin/main')
        requireEvidence(
            git('merge-base', revision, main) === revision,
            'Revision has not reached origin/main'
        )
    }
    if (recorded) {
        requireEvidence(
            git('merge-base', revision, head) === revision,
            'Receipt is not an ancestor of this checkout'
        )
        requireEvidence(
            !git('diff', '--name-only', revision, head, '--', ...dependencyPaths),
            'Changed qualification dependencies since the recorded revision'
        )
    }
    return head
}

function collect(paths: string[]) {
    const files = new Map<string, Buffer>()
    function visit(path: string) {
        const name = join(root, path)
        const stat = lstatSync(name)
        if (stat.isDirectory()) {
            for (const child of readdirSync(name)) {
                const entry = path + '/' + child
                if (entry !== 'tools/tvm/node_modules') visit(entry)
            }
        } else {
            requireEvidence(stat.isFile() && !files.has(path), 'Undeclared link or duplicate source ' + path)
            files.set(path, readFileSync(name))
        }
    }
    for (const path of paths) visit(path)
    return files
}

export function closure(tools: Checkers) {
    checkEvidence()
    const { files, hashes } = sources([])
    const dependencies = collect(producerPaths)
    const indexed = (name: string, bytes: Buffer) => tree(new Map([...dependencies, [name, bytes]]))
    return {
        fields: {
            profileSha256: tree(
                new Map([...collect(profilePaths), ['assumptions.json', Buffer.from(canonical(assumptions))]])
            ),
            sourcesLockSha256: digest(join(root, 'tvm-model/sources.lock.json')),
            modelTreeSha256: hashes.modelSha256,
            consumerTreeSha256: hashes.consumerSha256,
            checkerSha256: digest(tools.checker),
            coreCheckerSha256: digest(tools.core),
            mountsSha256: hashes.mountsSha256,
            ledgerSha256: digest(coverageFile),
            fixtureIndexSha256: tree(dependencies)
        },
        indices(proof: Buffer, references: Buffer, controls: Buffer) {
            return {
                proofIndexSha256: tree(new Map([...dependencies, ...files, ['proof.json', proof]])),
                referenceIndexSha256: indexed('references.json', references),
                controlsIndexSha256: indexed('controls.json', controls)
            }
        }
    }
}
