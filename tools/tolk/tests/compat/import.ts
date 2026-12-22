import { strict as assert } from 'node:assert'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { checkManifestToml, prepareActon } from '../../src/acton.ts'
import { loadManifest } from '../../src/manifest.ts'
import { ToolError } from '../../src/types.ts'

const root = new URL('../../', import.meta.url).pathname

test('import and build resolve aliases from the project root in helpers and nested tests', () => {
    const temp = mkdtempSync(join(tmpdir(), 'tolk-import-'))
    try {
        const project = join(temp, 'project')
        cpSync(join(root, 'examples/pair'), project, { recursive: true })
        const helper = join(project, 'contracts/types.tolk')
        const original = readFileSync(helper, 'utf8')
        const nested = join(project, 'tests/nested')
        mkdirSync(nested)
        const file = join(nested, 'helper.tolk')
        const manifest = loadManifest(project)
        const invalid = [
            [helper, '@contracts/../../outside', 'ACTON_PATH'],
            [file, '@contracts/../../outside', 'ACTON_PATH'],
            [file, '@unknown/types', 'ACTON_IMPORT'],
            [file, '../../../outside', 'ACTON_PATH']
        ] as const
        for (const [i, [source, specifier, code]] of invalid.entries()) {
            const gap = source === helper ? ' ' : ' /* mapped from Acton.toml */ '
            writeFileSync(source, `import${gap}"${specifier}"\n`)
            assert.throws(() => checkManifestToml(project), { exit: 2, code })
            assert.throws(() => prepareActon(project, join(temp, 'bad-' + i), manifest), { exit: 2, code })
            writeFileSync(source, source === helper ? original : '')
        }
        writeFileSync(file, '// import "@unknown/stale"\nimport "@contracts/../contracts/types"\n')
        mkdirSync(join(project, 'build'), { recursive: true })
        writeFileSync(join(project, 'build/stale.tolk'), 'import "@unknown/stale"\n')
        assert.deepEqual(checkManifestToml(project), ['Counter', 'Relay'])
        prepareActon(project, join(temp, 'valid'), manifest)
    } finally {
        rmSync(temp, { recursive: true, force: true })
    }
})

test('imports reject scripts and source escapes, and selected contract closure is isolated', () => {
    const temp = mkdtempSync(join(tmpdir(), 'tolk-import-'))
    try {
        const project = join(temp, 'project')
        cpSync(join(root, 'examples/pair'), project, { recursive: true })
        const original = readFileSync(join(project, 'Acton.toml'), 'utf8')
        const m = loadManifest(project)
        const selected: typeof m = {
            ...m,
            roles: { issuer: { treasury: 'issuer' }, c: { contract: 'Counter' } },
            cases: m.cases.slice(0, 1)
        }
        const build = prepareActon(project, join(temp, 'copy'), selected)
        assert.match(readFileSync(join(build, '..', 'Acton.toml'), 'utf8'), /\[contracts\.Counter\]/)
        assert.doesNotMatch(readFileSync(join(build, '..', 'Acton.toml'), 'utf8'), /\[contracts\.Relay\]/)
        assert.equal(readFileSync(join(project, 'Acton.toml'), 'utf8'), original)
        const withDependency = original.replace('depends = []', 'depends = ["Relay"]')
        writeFileSync(join(project, 'Acton.toml'), withDependency)
        const complete = prepareActon(project, join(temp, 'closure'), selected)
        assert.ok(readFileSync(join(complete, 'boc/Relay.boc')).length > 0)
        assert.equal(readFileSync(join(project, 'Acton.toml'), 'utf8'), withDependency)
        writeFileSync(join(project, 'Acton.toml'), original)
        const bad = join(temp, 'bad')
        cpSync(project, bad, { recursive: true })
        writeFileSync(join(bad, 'Acton.toml'), original + '\n[scripts]\nprebuild = "touch nope"\n')
        assert.throws(
            () => prepareActon(bad, join(temp, 'bad-copy'), selected),
            (e) => e instanceof ToolError && e.code === 'ACTON_HOOK'
        )
    } finally {
        rmSync(temp, { recursive: true, force: true })
    }
})

test('init inspects the ABI before writes and is repeatable for valid imports', () => {
    const temp = mkdtempSync(join(tmpdir(), 'tolk-init-'))
    try {
        const project = join(temp, 'project')
        cpSync(join(root, 'examples/single'), project, { recursive: true })
        const cli = join(root, 'src/cli.ts')
        const run = () => spawnSync(process.execPath, [cli, 'init', '.'], { cwd: project, encoding: 'utf8' })
        const acton = readFileSync(join(project, 'Acton.toml'), 'utf8')
        const manifest = readFileSync(join(project, 'rattle-tolk.json'), 'utf8')
        rmSync(join(project, 'verification'), { recursive: true })
        rmSync(join(project, 'rattle-tolk.json'))
        const contractPath = join(project, 'contracts/Counter.tolk')
        const source = readFileSync(contractPath, 'utf8')
        writeFileSync(
            contractPath,
            source.replace('get fun current(): int', 'get fun current(value: int): int')
        )
        const rejected = run()
        assert.equal(rejected.status, 2, rejected.stdout + rejected.stderr)
        const failure = JSON.parse(rejected.stdout) as {
            error?: { code?: string; path?: string; message?: string }
        }
        assert.equal(failure.error?.code, 'UNSUPPORTED')
        assert.equal(failure.error?.path, '/get_methods/0')
        assert.match(failure.error?.message ?? '', /Counter\.current/)
        assert.equal(readFileSync(join(project, 'Acton.toml'), 'utf8'), acton)
        assert.equal(
            readFileSync(contractPath, 'utf8'),
            source.replace('get fun current(): int', 'get fun current(value: int): int')
        )
        assert(!existsSync(join(project, 'rattle-tolk.json')))
        assert(!existsSync(join(project, 'verification')))

        writeFileSync(contractPath, source)
        const before = [acton, source]
        for (let i = 0; i < 2; i++) {
            const result = run()
            assert.equal(result.status, 0, result.stdout + result.stderr)
            assert.equal(readFileSync(join(project, 'Acton.toml'), 'utf8'), before[0])
            assert.equal(readFileSync(contractPath, 'utf8'), before[1])
        }
        writeFileSync(join(project, 'rattle-tolk.json'), manifest)
        const built = spawnSync(process.execPath, [cli, 'build'], { cwd: project, encoding: 'utf8' })
        assert.equal(built.status, 0, built.stdout + built.stderr)
        assert.match(JSON.parse(built.stdout).code.Counter, /^[a-f0-9]{64}$/)
    } finally {
        rmSync(temp, { recursive: true, force: true })
    }
})
