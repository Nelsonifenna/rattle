import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, readFileSync as read, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build, compile, sha } from '../driver.mjs'
import { checkMemory } from './address.mjs'
import { checkEntry, checker, entryOperands, root, verifyApplication } from './entry.mjs'
import { depositTerm, checkCalls } from './deposit.mjs'
import { checkLibrary, libraryScope } from './pure.mjs'
import { checkEcho } from './echo.mjs'
import { checkCounter, expectedOutput } from './counter.mjs'
import { checkFinite } from './finite.mjs'
import { attach, describe } from './artifact.mjs'
import { emitProject } from './project.mjs'
import { installedLibraries } from './libraries.mjs'

export function inputs() {
    const files = {}
    for (const tree of ['antt/lib', 'rattle/logic/semantics', 'tools/wasm/proofs']) {
        const base = resolve(root, '../../..', tree)
        for (const file of readdirSync(base, { recursive: true }).sort())
            if (file.endsWith('.antt') || file.endsWith('antt-project.json'))
                files[tree + '/' + file] = sha(read(join(base, file)))
    }
    for (const file of [
        'entry.mjs',
        'deposit.mjs',
        'certificate.mjs',
        'artifact.mjs',
        'project.mjs',
        'address.mjs',
        'pure.mjs',
        'echo.mjs',
        'libraries.mjs',
        'counter.mjs',
        'finite.mjs',
        'heap.mjs',
        'image.mjs',
        'routes.mjs'
    ])
        files[file] = sha(read(join(import.meta.dirname, file)))
    for (const file of ['contracts.json', 'credit.mir.txt']) files[file] = sha(read(join(root, file)))
    files['counter/expected.txt'] = sha(expectedOutput())
    for (const file of ['bin/rattle-wasm', 'cli.mjs'])
        files[file] = sha(read(resolve(import.meta.dirname, '..', file)))
    return sha(JSON.stringify(files))
}

function rebuild(project, scratch, profile, source) {
    const bundle = join(project, '.rattle-wasm')
    const out = join(scratch, '.rattle-wasm')
    mkdirSync(out)
    writeFileSync(join(scratch, 'main.rt'), source)
    if (profile === 'library' || profile === 'ffi')
        writeFileSync(join(scratch, 'ffi.json'), read(join(project, 'ffi.json')))
    if (profile === 'ffi') writeFileSync(join(scratch, 'ffi.mjs'), read(join(project, 'ffi.mjs')))
    const report = build(source, out, profile)
    for (const name of ['program.rtm', 'program.wasm', 'build.json', 'host.mjs'])
        assert.ok(read(join(out, name)).equals(read(join(bundle, name))), 'Changed ' + name)
    if (profile === 'node' || profile === 'threads')
        assert.ok(
            read(join(out, 'index.html')).equals(read(join(bundle, 'index.html'))),
            'Changed browser runner'
        )
    return { out, report }
}

export function inspectMemory(project) {
    const { profile } = JSON.parse(read(join(project, '.rattle-wasm/build.json')))
    assert.ok(
        ['node', 'library', 'ffi', 'threads'].includes(profile),
        'Expected a generator module before WASI conversion'
    )
    const scratch = mkdtempSync(join(tmpdir(), 'rattle-address-'))
    try {
        const { out, report } = rebuild(project, scratch, profile, read(join(project, 'main.rt')))
        return {
            ...checkMemory(out, report),
            inputs: inputs(),
            checker: sha(read(checker)),
            build: sha(read(join(out, 'build.json')))
        }
    } finally {
        rmSync(scratch, { recursive: true, force: true })
    }
}
function select({ profile, exports }, source, contracts, fromMir) {
    if (fromMir) {
        assert.equal(profile, 'node', 'Use --from-mir with a default Node.js build')
        return 'finite-mir'
    }
    if (profile === 'node') return sha(source) === contracts.counter.source ? 'counter' : 'u8-entry'
    if (profile === 'library') return sha(source) === contracts.credit.source ? 'credit' : libraryScope(exports)
    if (profile === 'ffi' && sha(source) === contracts.echo.source) return 'echo'
    throw Error('No translation theorem for this profile')
}

export async function certify(project, verify, output, fromMir = false) {
    if (output !== undefined) {
        assert.ok(verify && output.length, 'Use verify --emit-antt NEW_DIR')
        assert.ok(!existsSync(output), 'Choose a new directory for the AnTT project')
    }
    const bundle = join(project, '.rattle-wasm')
    const file = join(bundle, 'certificate.json')
    if (!verify) rmSync(file, { force: true })
    const saved = verify ? read(file, 'utf8') : null
    const source = read(join(project, 'main.rt'))
    const report = read(join(bundle, 'build.json'))
    const recorded = JSON.parse(report)
    const { profile } = recorded
    const contracts = JSON.parse(read(join(root, 'contracts.json')))
    const scope = select(recorded, source, contracts, fromMir)
    const arithmetic = scope === 'pure-u32' || scope === 'word-u32'
    // A stale certificate cannot make an unsupported program eligible.
    if (scope === 'u8-entry') entryOperands(source)
    const contract = contracts[scope]
    const scratch = mkdtempSync(join(tmpdir(), 'rattle-proof-'))
    try {
        if (scope === 'echo') {
            assert.equal(sha(read(join(project, 'ffi.json'))), contract.declarations, 'Changed echo ABI')
            assert.equal(sha(read(join(project, 'ffi.mjs'))), contract.binding, 'Changed echo binding')
        }
        if (scope === 'credit') {
            const abi = read(join(project, 'ffi.json'))
            assert.equal(sha(abi), contract.declarations, 'Changed credit ABI')
        }
        const { report: rebuilt } = rebuild(project, scratch, profile, source)
        const libraries = installedLibraries(read(join(bundle, 'program.rtm')), scope)
        const kernel = sha(read(checker))
        const proofs = inputs()
        const original = describe(project, scope, contract, kernel, proofs, libraries.digest)
        const fresh = describe(scratch, scope, contract, kernel, proofs, libraries.digest)
        const kit = attach(libraries, original, fresh)
        if (verify) {
            // Reject stale inputs early. A match still has to pass AnTT and
            // the byte comparison against the newly issued certificate.
            const previous = JSON.parse(saved)
            assert.ok(
                previous?.scope === scope &&
                    previous.modules &&
                    JSON.stringify(previous.receipt) === JSON.stringify(original) &&
                    previous.libraries === kit.digest &&
                    JSON.stringify(previous.contract) === JSON.stringify(contract),
                'Certificate differs from fresh evidence'
            )
            kit.expected = previous.modules
            if (scope === 'finite-mir') kit.returned = previous
        }
        let evidence
        if (scope === 'finite-mir') {
            evidence = await checkFinite(project, scratch, contract.assumptions, kit)
        } else if (scope === 'counter') {
            evidence = checkCounter(project, scratch, contract.assumptions, kit)
        } else if (scope === 'echo') {
            evidence = checkEcho(project, scratch, contract.assumptions, kit)
        } else if (scope === 'credit') {
            assert.equal(rebuilt.declarations, contract.declarations, 'Changed credit ABI')
            const replay = compile(source, 'app', scratch, 'main.rt', 'credit', rebuilt.exports)
            const listing = read(join(root, 'credit.mir.txt'), 'utf8').trimEnd()
            assert.equal(replay.listing, listing, 'Unexpected credit MIR')
            assert.equal(replay.mir, rebuilt.mir)
            assert.equal(sha(replay.bytes), rebuilt.module)
            const term = depositTerm(replay.bytes, read(join(scratch, 'app.rtm')), source)
            const application = verifyApplication(
                term,
                source,
                read(join(bundle, 'program.rtm')),
                read(join(bundle, 'program.wasm')),
                undefined,
                contract.assumptions,
                JSON.parse(read(join(scratch, 'ffi.json'))),
                kit
            )
            evidence = {
                calls: checkCalls(replay.bytes),
                listing: sha(listing),
                simulation: sha(read(join(root, 'output/src/CreditSimulation.antt'))),
                ...application
            }
        } else {
            evidence =
                arithmetic
                    ? checkLibrary(project, scratch, contract.assumptions, kit)
                    : await checkEntry(scratch, contract.assumptions, kit)
        }
        const { application, ...checked } = evidence
        assert.ok(application, 'Missing the linked AnTT project')
        const result = {
            ...checked,
            libraries: kit.digest,
            scope,
            contract,
            receipt: original,
            inputs: proofs,
            checker: kernel,
            report: sha(report),
            build: rebuilt
        }
        const encoded = JSON.stringify(result, null, 2) + '\n'
        if (verify) {
            assert.ok(saved === encoded, 'Certificate differs from fresh evidence')
            if (output !== undefined) emitProject(output, application)
        } else writeFileSync(file, encoded, { flag: 'wx' })
        return {
            scope,
            ...(arithmetic ? { exports: rebuilt.exports.map(({ name }) => name) } : {}),
            ...(checked.paths ? { paths: checked.paths, traces: checked.traces } : {}),
            ...(scope === 'finite-mir' ? { reason: checked.reason, code: checked.code } : {}),
            ...(scope === 'finite-mir' && checked.stdout
                ? { stdout: checked.stdout, outputBytes: checked.outputBytes }
                : {}),
            module: rebuilt.module,
            proof: rebuilt.proof,
            assumptions: contract.assumptions
        }
    } finally {
        rmSync(scratch, { recursive: true, force: true })
    }
}
