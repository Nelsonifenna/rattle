import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync as read, mkdtempSync, rmSync, mkdirSync, cpSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { list } from '../proofs/deposit.mjs'
import { build, sha } from '../driver.mjs'

// Use the kernel and proofs from the same archive that compiled the guest.
const installed = process.env.RATTLE_ECHO_PROJECT
const { verifyTerm } = await import(
    installed
        ? pathToFileURL(resolve(installed, '../../prefix/wasm/proofs/entry.mjs'))
        : '../proofs/entry.mjs'
)

function check(bytes, manifest, binding) {
    assert.ok(WebAssembly.validate(bytes))
    const args = [bytes, manifest, binding].map(list).join(' ')
    const imports = `from RattleWasmOutput.Echo use Checked, check
from std.List use [], ◌∷◌, ◌++◌`
    verifyTerm(
        `${imports}
from RattleWasm.Machine use with-memory, placed-none, blank, later, here, callee
from std.Path use refl
pub echo-run : Checked ${args}
echo-run = check ${args} refl refl refl
    (with-memory {l = record { minimum = 130; maximum = 4096 }} {memory = blank 8519680} refl placed-none,
     later (λ h. absurd (cc h)) here, callee {t = 12} refl refl refl,
     callee {t = 12} refl refl refl, callee {t = 3} refl refl refl)
`,
        `pub mod Proof
from Application.Proof use echo-run
${imports}
pub checked : Checked ${args}
checked = echo-run
`
    )
}

test('Run the decoded f64 caller from its initialized store and check the reply', (t) => {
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
    check(bytes, abi, host)

    const imports = (file) => WebAssembly.Module.imports(new WebAssembly.Module(file))
    const invalid = /(?:TypeMismatch|ExpectedRecord).*echo-run/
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
