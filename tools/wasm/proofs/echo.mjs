import { readFileSync as read } from 'node:fs'
import { join } from 'node:path'
import { sha } from '../driver.mjs'
import { list } from './deposit.mjs'
import { applicationClaim, strings, verifyTerm } from './entry.mjs'

const names = ['wasm', 'abi', 'host', 'src', 'mir']

function load(dir) {
    const bundle = join(dir, '.rattle-wasm')
    return {
        wasm: read(join(bundle, 'program.wasm')),
        abi: read(join(dir, 'ffi.json')),
        host: read(join(dir, 'ffi.mjs')),
        src: read(join(dir, 'main.rt')),
        mir: read(join(bundle, 'program.rtm'))
    }
}

// Seven steps lead to the import. The call consumes one step, then
// twelve steps return to the entry frame and finish the program.
export function echoTerm(input, assumptions) {
    const coverage = (n) => '(refl, '.repeat(n) + 'tt' + ')'.repeat(n)
    const unchanged = (n) => '(refl, refl, '.repeat(n) + 'tt' + ')'.repeat(n)
    const data = names.map((name) => `abbrev ${name} : Bytes\n${name} = ${list(input[name])}`)
    return `
from RattleWasmOutput.Echo use Checked, check
from RattleWasmOutput.EchoProof use EchoEvidence
from RattleWasmOutput.MirDecoder use Bytes
from RattleWasmOutput.EchoSource use foreign-id
from RattleWasmOutput.MirStartup use startup
from RattleWasm.Machine use with-memory, placed-none, blank, later, here, callee
from std.List use [], ◌∷◌, ◌++◌
from std.Option use some
from std.Path use refl

${data.join('\n\n')}

pub evidence : Checked wasm abi host src mir
evidence = check wasm abi host src mir refl (refl, refl, refl, refl, refl, refl) refl refl refl
    (with-memory {l = record { minimum = 130; maximum = 4096 }} {memory = blank 8519680} refl placed-none,
     later (λ h. absurd (cc h)) here, callee {t = 12} refl refl refl,
     callee {t = 12} refl refl refl, callee {t = 3} refl refl refl, ${coverage(7)}, ${coverage(12)})

pub certificate : EchoEvidence wasm abi host src mir ${strings(assumptions)}
certificate = record {
    contract = refl; checked = evidence; direct = (refl, refl, refl);
    small = startup mir (some foreign-id) (refl, λ _. refl);
    data-ok = λ _. ((refl, refl, refl, refl, refl, refl, refl), refl, refl);
    instructions = (callee {t = 12} refl refl refl, callee {t = 3} refl refl refl,
        ${unchanged(7)}, ${unchanged(12)})
}
`
}

// Read all five inputs again. The producer's names carry no authority.
export function echoClaim(input, terms, kit) {
    const files = names.map((name) => list(input[name])).join('\n    ')
    return applicationClaim('EchoEvidence', `${files}\n    ${strings(terms)}`, kit)
}

export function checkEcho(project, scratch, terms, kit) {
    const term = echoTerm(load(scratch), terms)
    const claim = echoClaim(load(project), terms, kit)
    verifyTerm(term, claim, { kit: kit.proof })
    return { obligation: sha(JSON.stringify([term, claim])) }
}
