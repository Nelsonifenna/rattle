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

function evidence({ source, mir, bytes }) {
    return `from Prim.Native.Nat use ℕ
from RattleWasm.Machine use here, later, callee
from RattleWasmOutput.Entry use name as entry-name
from RattleWasmOutput.MirDecoder use Bytes
from RattleWasmOutput.MirStartup use startup
from RattleWasmOutput.GuestStartup use start
from RattleWasmOutput.LoopInstalled use Checked
from std.List use List, [], ◌∷◌, ◌++◌
from std.Bool use false
from std.Option use none
from std.Path use ap, refl, ◌≡◌
from RattleWasm.Module use memory

abbrev head : List ℕ → ℕ
head [] = 0
head (x ∷ _) = x

abbrev src : Bytes
src = ${list(source)}
abbrev mir : Bytes
mir = ${list(mir)}
abbrev file : Bytes
file = ${list(bytes)}

pub application : Checked src mir file
application = record {
    exact = refl; selected = refl; depth = refl;
    small = startup mir none (tt, λ _. refl);
    guest = start false none file ((refl, refl, refl), tt);
    bytes = λ _. refl;
    frames = (
       later {e = record { name = [ 109, 101, 109, 111, 114, 121 ]; target = memory }}
          {name = entry-name} (λ h. let wrong : 109 ≡ 95 = ap head h in omega) here,
       callee {t = 11} refl refl refl, callee {t = 11} refl refl refl, refl, refl)
  }
`
}

test('Follow an infinite loop through every finite prefix of the linked program', async (t) => {
    const app = build(t, 'fn main() -> u8 { loop {} }')
    const exits = build(t, 'fn main() -> u8 { loop { break; } 42 }')
    assert.equal(exits.interpret().outcome, 'returned 42')

    // Only the host has a deadline. AnTT checks progress without a time limit.
    const { limits } = identity()
    const stopped = await execute(app.bytes, { ...limits, timeoutMs: 1000 })
    assert.deepEqual(stopped, { reason: 'timeout', code: 1, stdout: Buffer.alloc(0) })

    // Branch to the end of the enclosing block. The module still validates
    // and now reaches unreachable on the first iteration.
    const changed = Buffer.from(app.bytes)
    const loop = Buffer.from([3, 64, 12, 0, 11, 11, 0, 11, 11])
    const at = changed.indexOf(loop)
    assert.notEqual(at, -1)
    assert.equal(changed.lastIndexOf(loop), at)
    changed[at + 3] = 1
    assert.ok(WebAssembly.validate(changed))
    const trapped = await execute(changed, limits)
    assert.deepEqual(trapped, { reason: 'trap', code: 1, stdout: Buffer.alloc(0) })

    const proof = evidence(app)
    const kit = installedLibraries(app.mir, 'u8-entry')
    const claim = `pub mod Proof
from Application.Proof use application
from RattleWasmOutput.LoopInstalled use Certificate, certify
from Application.Kit use joined, booted
${kit.claim}
pub linked : Certificate ${list(app.source)} ${list(app.mir)} ${list(app.bytes)} files
linked = certify application verified joined booted
`
    verifyTerm(proof, claim, { kit: kit.proof })
    const invalid = `
pub wrong-source : Checked ${list(exits.source)} mir file
wrong-source = application

pub wrong-mir : Checked src ${list(exits.mir)} file
wrong-mir = application

pub wrong-branch : Checked src mir ${list(changed)}
wrong-branch = application
`
    assert.throws(
        () => verifyTerm(proof + invalid),
        (error) => {
            for (const reason of ['source', 'mir', 'branch'])
                assert.match(error.message, new RegExp('TypeMismatch.*wrong-' + reason))
            return true
        }
    )
})
