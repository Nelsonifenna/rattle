import { readFile } from 'node:fs/promises'

export async function checkCounter(stdout) {
    const expected = (await readFile(new URL('./expected.txt', import.meta.url), 'utf8')).trim().split('\n')
    const actual = stdout.trim().split('\n')
    for (let i = 0; i < Math.max(expected.length, actual.length); i++) {
        if (expected[i] !== actual[i]) {
            return {
                request: i + 1,
                expected: expected[i] ?? null,
                actual: actual[i] ?? null
            }
        }
    }
    return null
}

export function mutate(source) {
    const needle = 'self.last = q;'
    if (!source.includes(needle)) throw new Error('Counter update not found')
    return source.replace(needle, 'self.last = q + 1;')
}
