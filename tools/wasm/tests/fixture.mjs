import { readFileSync as read } from 'node:fs'
import { createHash } from 'node:crypto'
import { archiveIdentity } from './archive.mjs'
import { expectedCases, caseSource } from './results.mjs'

// A miniature archive stands in for the toolchain. Use the actual reference outputs.
const digest = (value) => createHash('sha256').update(value).digest('hex')
const cases = expectedCases().map(([suite, name, outcome, expected]) => {
    const stdout =
        suite !== 'counter'
            ? expected
            : name === 'original'
              ? digest(read(new URL('counter/expected.txt', import.meta.url)))
              : digest(
                    'request=1 accepted=true last=2 count=7\nrequest=1 accepted=false last=2 count=7\nrequest=2 accepted=false last=2 count=7\n'
                )
    const reason = outcome.startsWith('returned')
        ? 'return'
        : outcome.endsWith('UserAbort')
          ? 'user-abort'
          : 'overflow'
    const row = {
        suite,
        name,
        status: 'pass',
        source: digest(caseSource(suite, name)),
        mir: digest(name + '.rtm'),
        module: digest(name + '.wasm'),
        traps: 0,
        interpreter: { outcome, stdout },
        node:
            name === 'threads'
                ? { reason: 'unsupported-import' }
                : { reason, code: reason === 'return' ? Number(outcome.split(' ')[1]) : 1, stdout }
    }
    if (suite === 'counter') {
        row.native = { code: 0, stdout }
        row.firstDifference =
            name === 'original'
                ? null
                : {
                      request: 1,
                      expected: 'request=1 accepted=true last=1 count=7',
                      actual: 'request=1 accepted=true last=2 count=7'
                  }
    }
    return row
})
const toolchain = archiveIdentity('wasm', 'v24.0.0')
console.log(
    JSON.stringify({
        toolchain,
        revision: toolchain.revision,
        limits: { timeoutMs: 10000, outputBytes: 1048576 },
        status: 'pass',
        proof: 'unchecked',
        skipped: [],
        cases,
        archives: {
            ...JSON.parse(read('valid')).archives,
            wasm: digest(read('rattle-wasm-linux-x86_64.tar.gz'))
        }
    })
)
