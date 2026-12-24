import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { base, proofRejection } from '../src/proof.ts'

const pair = { v: join(base, 'examples/pair/verification'), libs: ['model', 'relay'] }
const output = [
    'ERROR: rattle failed: error executing RattleTheorem command',
    "error: `forward` has goals that its tactic doesn't prove",
    ' --> relay/src/lib.rt:2:1',
    '    goal returns, line 7 : result'
].join('\n')

test('The rejection identifies one transition and the first open goal', () => {
    assert.deepEqual(proofRejection(pair, output + '\n    goal another, line 8 : result'), {
        module: 'relay',
        definition: 'forward',
        goal: 'returns',
        kind: 'transition'
    })
})

test('An unrelated goal, a different source or an interrupted build cannot identify the rejection', () => {
    for (const log of [
        output.replace('RattleTheorem', 'RattleContracts'),
        output.replace('forward', 'bounce'),
        output.replace('relay/', 'model/'),
        output.replace(':2:1', ':1:1'),
        output.replace('    goal returns', '    expected returns'),
        output.replace('    goal returns', 'error: syntax error\n    goal returns'),
        output + '\nCommand terminated by signal 9',
        output + '\nResource exhausted',
        output + '\nBuild timed out'
    ])
        assert.equal(proofRejection(pair, log), undefined, log)
})

test('Two failed components identify the same registered theorem', () => {
    const v = join(base, 'research/accounting/pair/verification')
    const input = { v, libs: ['model'] }
    const lines = readFileSync(join(v, 'model/specs/Lib.antt'), 'utf8').split('\n')
    const body = lines.findIndex((line) => line.startsWith('record-priority r t sums'))
    assert(body > 0)
    const error = (line: number) =>
        'error: `grind_qf`: the goal does not follow.\n   --> model/specs/Lib.antt:' + line + ':6\n'
    const header = 'error executing RattleContracts command\n'
    const log = header + error(body + 2) + error(body + 3)
    assert.deepEqual(proofRejection(input, log), {
        kind: 'theorem',
        module: 'model',
        definition: 'record-priority',
        goal: 'record-priority'
    })
    assert.equal(proofRejection(input, log + 'error: syntax error\n'), undefined)
    assert.equal(proofRejection(input, log + error(lines.length + 1)), undefined)
})
