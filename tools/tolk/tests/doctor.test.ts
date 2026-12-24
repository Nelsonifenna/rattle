import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Ajv2020 } from 'ajv/dist/2020.js'
import schema from '../schemas/report.schema.json' with { type: 'json' }
import { base } from '../src/proof.ts'

const valid = new Ajv2020({ strictRequired: false, allowUnionTypes: true }).compile(schema)

test('Doctor identifies the selected installation even when Acton is missing', (t) => {
    const root = mkdtempSync(join(tmpdir(), 'two Tolk installations '))
    t.after(() => rmSync(root, { force: true, recursive: true }))
    const cwd = join(root, 'empty')
    mkdirSync(cwd)
    function install(name: string, version: string, revision: string, snapshot: boolean) {
        const path = join(root, name)
        const entry = join(path, 'src/cli.ts')
        for (const dir of ['src', 'schemas', 'fixtures'])
            cpSync(join(base, dir), join(path, dir), { recursive: true })
        symlinkSync(join(base, 'node_modules'), join(path, 'node_modules'))
        symlinkSync(process.execPath, join(path, 'node'))
        symlinkSync('/usr/bin/which', join(path, 'which'))
        symlinkSync(entry, join(path, 'rattle-tolk'))
        writeFileSync(join(path, 'package.json'), JSON.stringify({ type: 'module', version }))
        writeFileSync(join(path, 'REVISION'), revision)
        if (!snapshot) {
            const src = readFileSync(entry, 'utf8')
            writeFileSync(entry, src.replace("    'snapshot run --manifest FILE --dev',", ''))
        }
        return { path, entry, version, revision, snapshot }
    }
    const one = install('first', '1.0.0-test.1', 'a'.repeat(40), false)
    const two = install('second', '1.0.0-test.2', 'b'.repeat(40), true)
    for (const [selected, other] of [
        [one, two],
        [two, one]
    ]) {
        function run(command: string, exit: number) {
            const result = spawnSync('rattle-tolk', [command, '--json'], {
                cwd,
                env: { PATH: [selected.path, other.path].join(':') },
                encoding: 'utf8'
            })
            assert.equal(result.status, exit, result.stderr + result.stdout)
            const output = JSON.parse(result.stdout)
            assert(valid(output as unknown), JSON.stringify(valid.errors))
            return output
        }
        const help = run('help', 0)
        const report = run('doctor', 5)
        assert.deepEqual(report.commands, help.commands)
        assert.equal(
            report.commands.some((s: string) => s.startsWith('snapshot run ')),
            selected.snapshot
        )
        assert.equal(report.error.code, 'TOOL_MISSING')
        assert.equal(report.error.message, 'Check acton on PATH')
        const info = report.driverInfo
        assert.equal(info.path, selected.entry)
        assert.equal(info.version, selected.version)
        assert.equal(info.revision, selected.revision)
        assert.equal(info.profiles.includes('ton-snapshot-v1'), selected.snapshot)
        assert.equal(info.schemas.manifest, 1)
        assert.equal(info.schemas.snapshot, selected.snapshot ? 1 : undefined)
        assert.equal(report.paths.compiler, undefined)
        assert.equal(report.revision, undefined)
    }
})
