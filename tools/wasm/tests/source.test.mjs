import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const cli = process.env.RATTLE_WASM_CLI || join(import.meta.dirname, '../bin/rattle-wasm')

function project(t) {
    const cwd = mkdtempSync(join(tmpdir(), 'wasm source '))
    t.after(() => rmSync(cwd, { recursive: true, force: true }))
    return cwd
}

function invoke(cwd, ...args) {
    const result = spawnSync(cli, args, { cwd, encoding: 'utf8', timeout: 90000 })
    if (result.error) throw result.error
    return result
}

test('Accept a command adapter only on a WASI build', (t) => {
    const cwd = project(t)
    for (const args of [
        ['build', '--component', 'adapter.wasm'],
        ['build', '--wasi', '--component'],
        ['build', '--wasi', '--component', ''],
        ['build', '--wasi', '--component', 'adapter.wasm', 'extra'],
        ['build', '--library', '--component', 'adapter.wasm'],
        ['run', '--wasi', '--component', 'adapter.wasm']
    ]) {
        const { status, stderr, stdout } = invoke(cwd, ...args)
        assert.equal(status, 2, args.join(' '))
        assert.match(stderr, /^Usage: rattle-wasm build /)
        assert.equal(stdout, '')
    }
})

test('Keep comments and quoted literals out of the standalone restrictions', (t) => {
    const cwd = project(t)
    const source = String.raw`// env
/* outer /* thread */ include! mod missing; unsafe */
fn first<'thread>(x: &'thread u8) -> &'thread u8 { x }
fn main() {
    println!("thread");
    println!("quoted \"unsafe\" // /*");
    println!(r##"thread "# env"##);
    let _quote = '\'';
    let _char = 'λ';
    let _byte = b'"';
    let _bytes = br#"mod x; unsafe"#;
}
`
    writeFileSync(join(cwd, 'main.rt'), source)
    const build = invoke(cwd, 'build')
    assert.equal(build.status, 0, build.stderr)
    assert.equal(JSON.parse(build.stdout).source, createHash('sha256').update(source).digest('hex'))
    const run = invoke(cwd, 'run')
    assert.equal(run.status, 0, run.stderr)
    assert.equal(run.stdout, 'thread\nquoted "unsafe" // /*\nthread "# env\n')
})

test('Accept a line comment in every standalone profile', (t) => {
    const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8')
    for (const [profile, source, files] of [
        ['node', 'fn main() -> u8 { 0 }', []],
        ['threads', '#![dialect(Rust)]\n' + read('../vendor/diagnostic/threads/main.rs'), []],
        ['wasi', read('./wasi/main.rt'), ['./wasi/wasi.json']],
        ['ffi', read('./ffi/main.rt'), ['./ffi/ffi.json', './ffi/ffi.mjs']],
        ['library', read('../examples/credit/main.rt'), ['../examples/credit/ffi.json']]
    ]) {
        const cwd = project(t)
        writeFileSync(join(cwd, 'main.rt'), source + '\r\n// env')
        for (const file of files) writeFileSync(join(cwd, file.split('/').at(-1)), read(file))
        const args = profile === 'node' ? [] : ['--' + profile]
        const build = invoke(cwd, 'build', ...args)
        assert.equal(build.status, 0, profile + ': ' + build.stderr)
        assert.equal(JSON.parse(build.stdout).profile, profile)
    }
})

for (const profile of ['node', 'threads', 'ffi', 'library', 'wasi']) {
    test('Reject unsupported tokens before compiling the ' + profile + ' profile', (t) => {
        const cwd = project(t)
        const args = profile === 'node' ? [] : ['--' + profile]
        const restricted = [
            'mod missing;',
            'mod/**/r#type;',
            'fn example() { println!("//"); env!("NAME"); }',
            'fn example() { let s = r##"/* "# "##; include!("other.rt"); }',
            'mod/**/missing/* outer /* nested */ end */;',
            'mod // name\n missing;',
            '# /**/ [ /* comment */ path = "other.rt" ] mod file {}',
            'include!("other.rt");',
            'include_str!("data");',
            'include_bytes!("data");',
            'env!("HOME");',
            'option_env!("NAME");',
            'asm fn unsupported() {}',
            'global_asm!("nop");'
        ]
        if (profile !== 'threads') restricted.push('use std::thread;')
        if (!['ffi', 'library'].includes(profile)) restricted.push('unsafe fn f() {}', 'extern "C" fn f() {}')
        for (const fragment of restricted) {
            writeFileSync(join(cwd, 'main.rt'), '/* env */\n' + fragment + '\nfn main() {}\n')
            const result = invoke(cwd, 'build', ...args)
            assert.equal(result.status, 2, fragment)
            assert.equal(result.stderr.trim(), 'Unsupported source in the standalone profile', fragment)
        }
    })
}
