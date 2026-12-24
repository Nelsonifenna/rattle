import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { verifyTerm } from '../proofs/entry.mjs'

const source = readFileSync(new URL('./host-step.antt', import.meta.url), 'utf8')
test('Check the host transitions and their exact successors', () => verifyTerm(source))

const changes = [
    ['after-stop', 'deliver true threaded race c', 'deliver false threaded race c'],
    ['reverse-send', '1 site 15 second-job both-held', '0 site 15 second-job both-held'],
    ['reverse-start', 'reverse-send refl omega here', 'both-held refl omega here'],
    ['both-started', '0 site 14 job reverse-start', '0 site 15 job reverse-start'],
    ['after-stop', '{after = []} 0 site 15 job', '{after = []} 0 site 15 second-job'],
    ['delayed-limit', '16 17 blocked refl', '15 16 blocked refl'],
    [
        'both-held',
        'fetch-add pair-pool.workers [ held 0 site 14 job ] 15 refl',
        'fetch-add pair-pool.workers [ held 0 site 14 job ] 14 refl'
    ],
    ['tail-scan', 'unallocated ws 16 refl', 'unallocated ws 15 refl'],
    ['late-send', 'fetch-add released.workers [] 15 refl', 'fetch-add released.workers [] 14 refl'],
    [
        'late-start',
        'start-child replied [] [] [] 0 15 job',
        'start-child replied [] [] [] 0 15 [ 22, 8589934595, 64, 128 ]'
    ],
    ['second-sent', 'race won paused [ sent 1 15 second-job ]', 'race won paused [ sent 0 15 job ]'],
    [
        'last-slot',
        'fetch-add won.workers [ sent 1 15 second-job ] 16 refl',
        'fetch-add won.workers [] 16 refl'
    ],
    ['limit', 'worker-limit initial-pool [] [] 0 site job', 'worker-limit full [] [] 0 site job'],
    [
        'late-limit',
        'observe refl passed (observe refl late (remaining (finished [] fresh)))',
        'observe refl late (remaining (finished [] fresh))'
    ],
    ['late-limit', 'fetch-add full.workers [] 16 refl', 'fetch-add full.workers [] 15 refl'],
    ['restart', 'reuse-child full [] [] 0 1', 'reuse-child full [] [] 0 2'],
    ['restart', 'record st { memory = [ 88 ] }) ]', 'record st { memory = [ 89 ] }) ]'],
    ['exclusive', 'claim claimed ≡ none', 'claim claimed ≡ some claimed'],
    ['receive', 'wake (ready 7 (2147483649,', 'wake (ready 7 (2147483648,'],
    ['next-scan', 'scan 2 (drop 2 full.workers) ≡ none', 'scan 2 (drop 2 full.workers) ≡ some 1'],
    ['decoded-double', '96, 1, 124, 1, 124', '96, 1, 125, 1, 124'],
    ['decoded-double', '96, 1, 124, 1, 124', '96, 1, 124, 1, 125'],
    ['double-step', 'returned-to site [ 4607182418800017408 ]', 'returned-to site [ 0 ]'],
    ['abort-step', 'calling site [ 0 ]', 'active (frame 1 [ 106, 11 ] [ 1, 2 ] [] []) [] st'],
    ['cast-step', 'calling site [ 5 ]', 'calling site [ 4 ]'],
    ['cast-step', '(faulted st) [ map_refused 9 ]', '(faulted st) []'],
    ['arithmetic-overflow-step', 'calling site [ 6 ]', 'calling site [ 5 ]'],
    ['division-by-zero-step', 'calling site [ 7 ]', 'calling site [ 6 ]'],
    ['shift-out-of-range-step', 'calling site [ 8 ]', 'calling site [ 9 ]'],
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

test('Reject reuse behind the current cursor', () => {
    assert.throws(
        () =>
            verifyTerm(
                source +
                    `
pub rewind : History threaded [ spawn-import ] (small busy) replied [] []
rewind = reuse-child released [] [] 0 1 site fresh 7 9223372039002259457 32 64 1 thread
    past-first refl omega refl here (callee refl refl refl)
`
            ),
        /TypeMismatch.*rewind/
    )
})

test('Reject a second publication to a reserved slot before startup', () => {
    assert.throws(
        () =>
            verifyTerm(
                source +
                    `
pub duplicate : History threaded [ spawn-import ] race
    (record won { workers = [ returned-to site [ 1 ] [ 88 ], returned-to site [ 1 ] [ 88 ] ] ++ drop 1 others })
    [] [ sent 1 15 second-job, sent 0 15 job ]
duplicate = send-job won [] [ sent 1 15 second-job ] [] 0 site 15 job
    (reserve-job won [] [ sent 1 15 second-job ] 0 site 7 9223372039002259457 32 64 15
    second-sent refl (fetch-add won.workers [ sent 1 15 second-job ] 15 refl) omega) refl
`
            ),
        /TypeMismatch.*duplicate/
    )
})

test('Reject a seventeenth reservation while the last sender is paused', () => {
    assert.throws(
        () =>
            verifyTerm(
                source +
                    `
pub overflow : History threaded [ spawn-import ] race race []
    [ held 0 site 15 job, held 1 site 16 second-job ]
overflow = reserve-job race [] [ held 0 site 15 job ] 1 site 22 8589934595 64 128 16
    blocked refl (fetch-add race.workers [ held 0 site 15 job ] 16 refl) omega
`
            ),
        /omega.*overflow|overflow.*omega/i
    )
})
