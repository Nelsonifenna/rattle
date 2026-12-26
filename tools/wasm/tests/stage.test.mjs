import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

const wasm = resolve(import.meta.dirname, '..')
const repo = resolve(wasm, '../..')

function invoke(...args) {
    const result = spawnSync('bash', args, { cwd: repo, encoding: 'utf8' })
    if (result.error) throw result.error
    return result
}

test('Accept the checked out Rattle tree and reject a different one', () => {
    const script = 'source "$1/stage.sh" && check_rattle_tree "$2"'
    const tree = invoke('-c', 'git rev-parse HEAD:rattle')
    assert.equal(tree.status, 0, tree.stderr)
    const source = invoke('-c', script, 'test', wasm, tree.stdout.trim())
    assert.equal(source.status, 0, source.stderr)
    const other = invoke('-c', script, 'test', wasm, '0'.repeat(40))
    assert.equal(other.status, 1)
    assert.match(other.stderr, /Unreviewed Rattle tree/)
})

test('Stop before compiling, sealing or packaging without the compiler notices', t => {
    const dir = mkdtempSync(join(tmpdir(), 'wasm stage '))
    t.after(() => rmSync(dir, { recursive: true, force: true }))
    const build = join(dir, 'rattle', 'build')
    const notices = join(build, 'notices')
    const readme = join(notices, 'README.md')
    const output = join(dir, 'output')
    mkdirSync(build, { recursive: true })
    const reject = () => {
        for (const [command, input] of [['prepare', dir], ['seal', dir], ['package', build]]) {
            const result = invoke(join(wasm, command + '.sh'), input, output)
            assert.equal(result.status, 1, result.stderr)
            assert.ok(result.stderr.includes(readme), result.stderr)
            assert.equal(existsSync(output), false, command)
        }
    }
    reject()
    mkdirSync(notices)
    reject()
    writeFileSync(readme, '')
    reject()
    rmSync(readme)
    writeFileSync(join(dir, 'elsewhere'), 'unrelated')
    symlinkSync(join(dir, 'elsewhere'), readme)
    reject()
    rmSync(readme)
    writeFileSync(readme, 'Licenses for the compiler')
    const link = join(notices, 'license')
    symlinkSync(join(dir, 'elsewhere'), link)
    reject()
    rmSync(link)
    const result = invoke('-c', 'source "$1/stage.sh" && check_notices "$2"', 'test', wasm, notices)
    assert.equal(result.status, 0, result.stderr)
})
