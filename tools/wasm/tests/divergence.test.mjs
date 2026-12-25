import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync as read, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const home = resolve(process.env.RATTLE_HOST_HOME || join(import.meta.dirname, '..'))
const { compile, identity } = await import(pathToFileURL(join(home, 'driver.mjs')))
const { execute } = await import(pathToFileURL(join(home, 'host.mjs')))
const { list } = await import(pathToFileURL(join(home, 'proofs/deposit.mjs')))
const { installedLibraries } = await import(pathToFileURL(join(home, 'proofs/libraries.mjs')))
const { verifyTerm } = await import(pathToFileURL(join(home, 'proofs/entry.mjs')))

function build(t, text) {
    const dir = mkdtempSync(join(tmpdir(), 'Loop test '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const source = Buffer.from(text + '\n')
    const result = compile(source, 'app', dir)
    assert.equal(result.traps, 0)
    return { ...result, source, mir: read(join(dir, 'app.rtm')) }
}

const imports = `from Prim.Native.Nat use ℕ
from RattleWasm.Machine use here, later, callee
from RattleWasmOutput.Entry use name as entry-name
from RattleWasmOutput.MirDecoder use Bytes
from RattleWasmOutput.MirStartup use startup
from RattleWasmOutput.GuestStartup use start
from RattleWasmOutput.LoopApplication use Checked
from RattleWasmOutput.LoopInstalled use empty, increment
from std.List use List, [], ◌∷◌, ◌++◌
from std.Bool use false
from std.Option use none
from std.Path use ap, refl, ◌≡◌
from RattleWasm.Module use memory

abbrev head : List ℕ → ℕ
head [] = 0
head (x ∷ _) = x

`

function evidence({ source, mir, bytes }, profile, label = 'application') {
    const slots = `(
       later {e = record { name = [ 109, 101, 109, 111, 114, 121 ]; target = memory }}
          {name = entry-name} (λ h. let wrong : 109 ≡ 95 = ap head h in omega) here,
       callee {t = 11} refl refl refl, callee {t = 11} refl refl refl, refl, refl)`
    const frames = profile === 'empty' ? slots : `(${slots}, callee {t = 13} refl refl refl)`
    return `
pub ${label} : Checked ${profile} ${list(source)} ${list(mir)} ${list(bytes)}
${label} = record {
    exact = refl; selected = refl; depth = refl;
    small = startup ${list(mir)} none (tt, λ _. refl);
    guest = start false none ${list(bytes)} ((refl, refl, refl), tt);
    bytes = λ _. refl; frames = ${frames}
  }
`
}

function check(app, profile) {
    const kit = installedLibraries(app.mir, 'u8-entry')
    const methods = profile === 'empty' ? 'tt' : '(refl, refl, refl, refl)'
    const claim = `pub mod Proof
from Application.Proof use application
from RattleWasmOutput.LoopApplication use Certificate, certify
from RattleWasmOutput.LoopInstalled use ${profile}
from Application.Kit use joined, booted
from std.Path use refl
${kit.claim}
pub linked : Certificate ${profile} ${list(app.source)} ${list(app.mir)} ${list(app.bytes)} files
linked = certify ${profile} application verified joined booted ${methods}
`
    verifyTerm(imports + evidence(app, profile), claim, { kit: kit.proof })
}

// Rebuild the evidence at each changed input. Merely applying the
// original certificate at a different type would skip the decoder.
function reject(app, profile, edits) {
    let bad = imports
    for (const [reason, patch] of Object.entries(edits))
        bad += evidence({ ...app, ...patch }, profile, 'wrong-' + reason)
    assert.throws(
        () => verifyTerm(bad),
        (error) => {
            for (const reason of Object.keys(edits))
                assert.match(error.message, new RegExp('TypeMismatch.*wrong-' + reason))
            return true
        }
    )
}

async function timeout(bytes) {
    const stopped = await execute(bytes, { ...identity().limits, timeoutMs: 1000 })
    assert.deepEqual(stopped, { reason: 'timeout', code: 1, stdout: Buffer.alloc(0) })
}

function replaceByte(bytes, pattern, index, value) {
    const changed = Buffer.from(bytes)
    const sequence = Buffer.from(pattern)
    const at = changed.indexOf(sequence)
    assert.notEqual(at, -1)
    assert.equal(changed.lastIndexOf(sequence), at)
    changed[at + index] = value
    assert.ok(WebAssembly.validate(changed))
    return changed
}

test('Follow an infinite loop through every finite prefix of the linked program', async (t) => {
    const app = build(t, 'fn main() -> u8 { loop {} }')
    const exits = build(t, 'fn main() -> u8 { loop { break; } 42 }')
    assert.equal(exits.interpret().outcome, 'returned 42')

    // Only the host has a deadline. The proof covers every instruction budget.
    await timeout(app.bytes)

    // Branch to the end of the enclosing block. The module still validates
    // and now reaches unreachable on the first iteration.
    const changed = replaceByte(app.bytes, [3, 64, 12, 0, 11, 11, 0, 11, 11], 3, 1)
    const trapped = await execute(changed, identity().limits)
    assert.deepEqual(trapped, { reason: 'trap', code: 1, stdout: Buffer.alloc(0) })

    check(app, 'empty')
    reject(app, 'empty', {
        source: { source: exits.source },
        mir: { mir: exits.mir },
        branch: { bytes: changed }
    })
})

test('Resolve wrapping_add in core and follow its return on every turn', async (t) => {
    const text = 'fn main() -> u8 { let mut n: u32 = 0; loop { n = n.wrapping_add(1); } }'
    const app = build(t, text)
    const other = build(t, text.replace('add(1)', 'add(2)'))

    // Subtracting one instead of adding it still loops without output.
    // The local values and the method body must agree with the MIR.
    const changed = replaceByte(app.bytes, [32, 0, 32, 1, 106, 33, 4, 32, 4], 4, 107)
    for (const bytes of [app.bytes, other.bytes, changed]) await timeout(bytes)

    check(app, 'increment')
    reject(app, 'increment', {
        argument: { mir: other.mir },
        call: { bytes: other.bytes },
        method: { bytes: changed }
    })
})
