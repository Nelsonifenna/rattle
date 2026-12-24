import { readFileSync } from 'node:fs'

const original = readFileSync(new URL('./expected.txt', import.meta.url), 'utf8')
const mutant =
    'request=1 accepted=true last=2 count=7\n' +
    'request=1 accepted=false last=2 count=7\n' +
    'request=2 accepted=false last=2 count=7\n'

export function counterTrace(name) {
    return name === 'mutant' ? mutant : original
}

function writes(stdout) {
    return stdout.length ? stdout.toString().split(/(?<=\n)/) : []
}

function firstDifference(expected, runners) {
    const line = (s) => s.replace(/\n$/, '')
    for (let i = 0; i < expected.length; i++) {
        for (const [runner, actual] of runners) {
            if (i >= actual.length) {
                return { write: i + 1, runner, expected: line(expected[i]), actual: null }
            }
            if (actual[i] === expected[i]) continue
            const keepNewline = line(expected[i]) === line(actual[i])
            return {
                write: i + 1,
                runner,
                expected: keepNewline ? expected[i] : line(expected[i]),
                actual: keepNewline ? actual[i] : line(actual[i])
            }
        }
    }
    for (const [runner, actual] of runners) {
        if (actual.length > expected.length) {
            return { write: expected.length + 1, runner, expected: null, actual: line(actual[expected.length]) }
        }
    }
    return null
}

export function checkCounter(name, observations) {
    const runners = ['interpreter', 'native', 'node'].map((runner) => [runner, writes(observations[runner])])
    const difference = firstDifference(writes(counterTrace(name)), runners)
    if (difference || name !== 'mutant') return difference

    // All runners reproduced the source mutation. Check it against the original requests.
    const change = firstDifference(writes(original), runners)
    return change && { request: change.write, expected: change.expected, actual: change.actual }
}

export function mutate(source) {
    const needle = 'self.last = q;'
    if (!source.includes(needle)) throw new Error('Counter update not found')
    return source.replace(needle, 'self.last = q + 1;')
}
