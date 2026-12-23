import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { verifyTerm } from '../proofs/entry.mjs'

const source = readFileSync(new URL('./host-step.antt', import.meta.url), 'utf8')
test('Check the host transitions and their exact successors', () => verifyTerm(source))

const changes = [
    ['limit', 'worker-limit initial-pool 0 site job occupied', 'worker-limit full 0 site job occupied'],
    [
        'late-limit',
        'observe refl passed (observe refl late (remaining (finished [] fresh)))',
        'observe refl late (remaining (finished [] fresh))'
    ],
    ['late-limit', 'fetch-add full.workers 16 refl', 'fetch-add full.workers 15 refl'],
    ['restart', 'reuse-child full 0 1', 'reuse-child full 0 2'],
    ['restart', 'record st { memory = [ 88 ] }) ]', 'record st { memory = [ 89 ] }) ]'],
    ['exclusive', 'claim claimed ≡ none', 'claim claimed ≡ some claimed'],
    ['receive', 'wake (ready 7 (2147483649,', 'wake (ready 7 (2147483648,'],
    ['next-scan', 'scan 2 (drop 2 full.workers) ≡ none', 'scan 2 (drop 2 full.workers) ≡ some 1'],
    ['decoded-double', '96, 1, 124, 1, 124', '96, 1, 125, 1, 124'],
    ['decoded-double', '96, 1, 124, 1, 124', '96, 1, 124, 1, 125'],
    ['double-step', 'returned-to site [ 4607182418800017408 ]', 'returned-to site [ 0 ]'],
    ['abort-step', 'calling site [ 0 ]', 'active (frame 1 [ 106, 11 ] [ 1, 2 ] [] []) [] st'],
    ['refuse-step', 'returned-to site [ 0 ] st.memory', 'returned-to site [ 0 ] []'],
    ['exit-step', 'calling site [ 23 ]', 'finished [ 23 ] st'],
    ['exit-step', 'wasi-exited 23', 'wasi-exited 24'],
    ['written', '≡ some [ 65, 66 ]', '≡ some [ 65, 66, 67 ]'],
    ['short-step', '65536 s.store.memory)) (pos 2)', '65536 s.store.memory)) (pos 3)'],
    ['short-step', 'WasiHost [ write-import ] (λ _. true)', 'WasiHost [ write-import ] (λ _. false)'],
    ['unlock', 'shared-memory = [ 0, 0, 0, 0, 88 ]', 'shared-memory = [ 0, 0, 0, 0, 89 ]'],
    ['mismatch', 'site [ 1 ] waiting.shared-memory', 'site [ 0 ] waiting.shared-memory'],
    ['worker-step', 'stdout sys 0', 'stdout sys 1'],
    ['worker-step', '(printed sys 0 site 0 3)', '(record sys { shared-memory = [] })'],
    [
        'ffi-step',
        'foreign-import decl',
        'foreign-import (record decl { sig = record { parameters = [ i64 ]; results = [ i32 ] } })'
    ],
    [
        'ffi-step',
        'host-trace = [ map_refused 8 ] })\nffi-step',
        'host-trace = [ map_refused 9 ] })\nffi-step'
    ],
    ['callback-step', 'frame 1 local-code.code [] [ 41 ]', 'frame 1 local-code.code [] [ 42 ]']
]
for (const [name, before, after] of changes) {
    test('Reject ' + name + ' with ' + after.split('\n')[0], () => {
        const edited = source.replace(before, after)
        assert.notEqual(edited, source)
        assert.throws(() => verifyTerm(edited), new RegExp('TypeMismatch.*' + name))
    })
}
