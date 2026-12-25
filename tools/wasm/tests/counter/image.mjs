import { list } from '../../proofs/deposit.mjs'
import { verifyTerm } from '../../proofs/entry.mjs'
import { sha } from '../../driver.mjs'
import { counterLinks } from './links.mjs'
import { split } from '../host-image.mjs'

// Check what the edited guest actually does first. The consumer always
// asks for the original three writes to stdout with the same source and MIR.
export function counterTerms(source, mir, bytes, output, fd) {
    const { image, names, definitions } = split(bytes)
    const { inputs, table } = counterLinks(mir, names, definitions)
    const observed = fd === null ? 'trapped' : `prints ${fd} ${list(output)}`
    const producer = `from Prim.Native.Nat use ℕ
from RattleWasmOutput.CounterImage use Image
from RattleWasmOutput.CounterLinks use Binding
from RattleWasmOutput.CounterTrace use success, ${fd === null ? 'trapped' : 'prints'}
from std.List use List, [], ◌∷◌, ◌++◌
from std.Path use refl, ◌≡◌

abbrev pub image : Image
image = ${image}

abbrev pub proposed : List Binding
proposed = ${table}

abbrev pub digest : List ℕ
digest = ${list(Buffer.from(sha(bytes), 'hex'))}

pub observed : success image ≡ ${observed}
observed = refl
`
    const consumer = `pub mod Proof
from Prim.Native.Nat use ℕ
from Application.Proof use image, digest, proposed
from RattleWasmOutput.Counter use check-add
from RattleWasmOutput.CounterCalls use Calls
from RattleWasmOutput.CounterImage use Image
from RattleWasmOutput.CounterLinks use Library, bindings
from RattleWasmOutput.CounterMain use HasMain, check-main
from RattleWasmOutput.CounterTrace use Execution
from RattleWasmOutput.CounterHost use Evidence
from std.List use List, [], ◌∷◌, ◌++◌
from std.Option use some
from std.Path use refl, ◌≡◌

abbrev file : Image
file = ${image}

pub bound : (image ≡ file) × (digest ≡ ${list(Buffer.from(sha(bytes), 'hex'))})
bound = (refl, refl)

abbrev input : List ℕ
input = ${list(source)}

abbrev application : List ℕ
application = ${list(mir)}

abbrev libraries : List Library
libraries = ${inputs}

abbrev out : List ℕ
out = ${list(output)}

pub verify-main : HasMain input application
verify-main = check-main input application (1, 7) (1, 7) (2, 1) refl refl refl

pub verify-links : bindings application libraries file ≡ some proposed
verify-links = refl

pub verify-calls : Calls input file proposed
verify-calls = (refl, refl)

pub verify-execution : Execution file out
verify-execution = refl

pub checked : Evidence input application libraries file proposed out
checked = record { method = check-add input application refl refl; main = verify-main; expected = (refl, refl);
    size = refl; bindings = refl; linked = verify-links; calls = verify-calls; execution = verify-execution }
`
    return { producer, consumer }
}

export function verifyCounter(source, mir, bytes, output, fd) {
    const { producer, consumer } = counterTerms(source, mir, bytes, output, fd)
    // Cover both replies to every growth request without trusting cached declarations.
    verifyTerm(producer, consumer, { stepLimit: 500_000_000 })
}
