import assert from 'node:assert/strict'
import { readFileSync as read } from 'node:fs'
import { join } from 'node:path'
import { identity, sha } from '../driver.mjs'
import { list } from './deposit.mjs'

// Read the original project and the independent rebuild through the same
// interface. Do not copy a digest or a command from a saved certificate.
export function describe(project, scope, contract, checker, proofs, libraries) {
    const bundle = join(project, '.rattle-wasm')
    const report = read(join(bundle, 'build.json'))
    const { profile, flags, commands } = JSON.parse(report)
    const tools = identity()
    const files = {
        compiler: tools.compiler,
        generator: tools.generatorBinary,
        stage: tools.stage,
        driver: tools.driver,
        inspector: tools.inspector,
        checker,
        proofs,
        libraries,
        contract: sha(JSON.stringify(contract)),
        'main.rt': sha(read(join(project, 'main.rt'))),
        'program.rtm': sha(read(join(bundle, 'program.rtm'))),
        'program.wasm': sha(read(join(bundle, 'program.wasm'))),
        'build.json': sha(report),
        'host.mjs': sha(read(join(bundle, 'host.mjs')))
    }
    if (profile === 'node') files['index.html'] = sha(read(join(bundle, 'index.html')))
    if (profile === 'library' || profile === 'ffi') files['ffi.json'] = sha(read(join(project, 'ffi.json')))
    if (profile === 'ffi') files['ffi.mjs'] = sha(read(join(project, 'ffi.mjs')))
    return { scope, profile, flags, commands, files }
}

// Every string is data, including the user-defined export names.
function bytes(text) {
    assert.ok(typeof text === 'string' && text.length > 0, 'Missing build input')
    return list(Buffer.from(text))
}

function args(values) {
    assert.ok(Array.isArray(values) && values.length, 'Missing argument vector')
    return '[ ' + values.map(bytes).join(', ') + ' ]'
}

export function buildTerm({ scope, profile, flags, commands, files }) {
    const inputs = Object.entries(files).map(([name, hash]) => {
        assert.match(hash, /^[a-f0-9]{64}$/, 'Expected SHA-256 for ' + name)
        return '(' + bytes(name) + ', ' + list(Buffer.from(hash, 'hex')) + ')'
    })
    return `record {
    scope = ${bytes(scope)}; profile = ${bytes(profile)};
    flags = ${args(flags)};
    compiler = ${args(commands.compiler)};
    generator = ${args(commands.generator)};
    files = [ ${inputs.join(',\n        ')} ]
  }`
}

export function attach(kit, original, rebuilt) {
    const proof = `from RattleWasmOutput.BuildRecipe use Build
${kit.proof}
abbrev pub produced : Build
produced = ${buildTerm(rebuilt)}
`
    return { ...kit, proof, receipt: original }
}

export function receiptTerm(type, args, expected) {
    const request = {
        Library: 'pure',
        WordEvidence: 'words',
        CreditEvidence: 'credit',
        EntryEvidence: 'entry',
        EchoEvidence: 'echo'
    }[type]
    assert.ok(request, 'Missing build recipe')
    return `
abbrev requested : Artifact.Request
requested = Artifact.${request} ${args}

abbrev expected : Build
expected = ${buildTerm(expected)}

pub receipt : Artifact.Receipt requested files expected
receipt = Artifact.bind requested files produced linked (refl, refl, refl, refl, refl, refl, refl)
`
}
