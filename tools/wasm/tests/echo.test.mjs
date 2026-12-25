import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync as read, mkdtempSync, rmSync, mkdirSync, cpSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { list } from '../proofs/deposit.mjs'
import { build, mirLibraries, sha } from '../driver.mjs'
import { libraries } from '../proofs/libraries.mjs'
import binding from './echo/ffi.mjs'

// Use the kernel and proofs from the same archive that compiled the guest.
const installed = process.env.RATTLE_ECHO_PROJECT
const { verifyTerm } = await import(
    installed
        ? pathToFileURL(resolve(installed, '../../prefix/wasm/proofs/entry.mjs'))
        : '../proofs/entry.mjs'
)

function execute(bytes) {
    const bits = (n) => {
        const word = Buffer.alloc(8)
        word.writeDoubleLE(n)
        return word.readBigUInt64LE()
    }
    const calls = []
    const { 'app::echo': echo } = binding()
    const other = () => assert.fail('Unexpected runtime call')
    const blank = Buffer.alloc(130 * 65536)
    const memory = () => Buffer.from(instance.exports.memory.buffer)
    const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), {
        rattle: { abort: other, trap: other, remainder: other },
        ffi: {
            'app::echo': (value) => {
                assert.ok(blank.equals(memory()))
                const reply = echo(value)
                calls.push(bits(value), bits(reply))
                assert.ok(blank.equals(memory()))
                return reply
            }
        }
    })
    calls.push(instance.exports._start())
    assert.ok(blank.equals(memory()))
    return calls
}

function verify(bytes, manifest, binding, source, mir, observed) {
    assert.ok(WebAssembly.validate(bytes))
    const args = [bytes, manifest, binding, source, mir].map(list).join(' ')
    const coverage = (steps) => '(refl, '.repeat(steps) + 'tt' + ')'.repeat(steps)
    const imports = `from RattleWasmOutput.Echo use Checked, check
from std.List use [], ◌∷◌, ◌++◌`
    const files = installed ? mirLibraries.map((key) => resolve(installed, '../../prefix/wasm/stage', key + '.rtm')) : undefined
    const receipt = observed
        ? `from RattleWasmOutput.CounterLinks use Library
from RattleWasmOutput.Echo use Installed
from std.List use List
from std.Path use refl

abbrev libraries : List Library
libraries = ${libraries(files)}

pub receipt : Installed ${args} libraries [ ${observed.join(', ')} ]
receipt = (echo-run, refl, refl)`
        : ''
    verifyTerm(
        `${imports}
from RattleWasm.Machine use with-memory, placed-none, blank, later, here, callee
from std.Path use refl
pub echo-run : Checked ${args}
echo-run = check ${args} refl (refl, refl, refl, refl, refl, refl) refl refl refl
    (with-memory {l = record { minimum = 130; maximum = 4096 }} {memory = blank 8519680} refl placed-none,
     later (λ h. absurd (cc h)) here, callee {t = 12} refl refl refl,
     callee {t = 12} refl refl refl, callee {t = 3} refl refl refl, ${coverage(7)}, ${coverage(12)})
`,
        `pub mod Proof
from Application.Proof use echo-run
${imports}
${receipt}
pub checked : Checked ${args}
checked = echo-run
`,
        { stepLimit: 500_000_000 }
    )
}

test('Check every Echo run against the linked MIR and the reply seen in Node.js', (t) => {
    const project = installed ?? mkdtempSync(join(tmpdir(), 'echo-'))
    if (!installed) {
        t.after(() => rmSync(project, { recursive: true, force: true }))
        cpSync(new URL('./echo/', import.meta.url), project, { recursive: true })
        const dir = join(project, '.rattle-wasm')
        mkdirSync(dir)
        build(read(join(project, 'main.rt')), dir, 'ffi')
    }
    const bytes = read(join(project, '.rattle-wasm/program.wasm'))
    const abi = read(join(project, 'ffi.json'))
    const host = read(join(project, 'ffi.mjs'))
    const source = read(join(project, 'main.rt'))
    const mir = read(join(project, '.rattle-wasm/program.rtm'))
    const check = (wasm, manifest, binding) => verify(wasm, manifest, binding, source, mir)
    const observed = execute(bytes)
    verify(bytes, abi, host, source, mir, observed)
    const altered = observed.with(1, 0n)
    assert.throws(() => verify(bytes, abi, host, source, mir, altered), /TypeMismatch.*receipt/)

    const imports = (file) => WebAssembly.Module.imports(new WebAssembly.Module(file))
    const invalid = /(?:TypeMismatch|ExpectedRecord).*echo-run/
    const changedSource = Buffer.from(source.toString().replace('echo(1.0)', 'echo(2.0)'))
    assert.throws(() => verify(bytes, abi, host, changedSource, mir), invalid)
    const recursive = Buffer.from(mir)
    assert.equal(mir.readBigUInt64LE(187), mir.readBigUInt64LE(59))
    recursive.writeBigUInt64LE(mir.readBigUInt64LE(127), 187)
    assert.throws(() => verify(bytes, abi, host, source, recursive), invalid)
    const otherArgument = Buffer.from(mir)
    assert.equal(mir.readDoubleLE(204), 1)
    otherArgument.writeDoubleLE(2, 204)
    assert.throws(() => verify(bytes, abi, host, source, otherArgument), invalid)
    const foreign = Buffer.from(mir)
    const label = mir.indexOf('app::echo::adapter')
    assert.ok(label > 0)
    foreign[label] ^= 1
    assert.throws(() => verify(bytes, abi, host, source, foreign), invalid)
    const declaration = Buffer.from(mir)
    const binary64 = mir.indexOf(Buffer.from([7, 1, 7, 1]), mir.indexOf('generated_'))
    assert.ok(binary64 > 0)
    declaration[binary64 + 1] = 0
    assert.throws(() => verify(bytes, abi, host, source, declaration), invalid)
    for (const [pos, old, value] of [
        [0x462, 3, 16], // Redirect the adapter to itself.
        [0xb8, 1, 2], // Add a callback slot.
        [0xbd, 130, 131], // Increase the initial memory.
        [0x11c, 0, 1] // Change the allocator's failure result.
    ]) {
        const changed = Buffer.from(bytes)
        assert.equal(changed[pos], old)
        changed[pos] = value
        assert.notEqual(sha(changed), sha(bytes))
        assert.deepEqual(imports(changed), imports(bytes))
        assert.throws(() => check(changed, abi, host), invalid)
    }
    const prefix = bytes.subarray(0, 0xa3)
    assert.deepEqual(imports(prefix), imports(bytes))
    assert.throws(() => check(prefix, abi, host), invalid)
    assert.throws(() => check(bytes, Buffer.from(abi.toString().replace('f64', 'f32')), host), invalid)
    assert.throws(() => check(bytes, abi, Buffer.from(host.toString().replace('=> value', '=> 0'))), invalid)
})
