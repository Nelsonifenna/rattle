import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Adapted from Jerry Xiao's Preview 1 table in i098/rattle.wasm at a36819b40
// Each i stands for i32 and each l for i64. Only proc_exit has no result
const preview1 = new Map([
    ['args_get', 'ii'],
    ['args_sizes_get', 'ii'],
    ['environ_get', 'ii'],
    ['environ_sizes_get', 'ii'],
    ['clock_res_get', 'ii'],
    ['clock_time_get', 'ili'],
    ['fd_advise', 'illi'],
    ['fd_allocate', 'ill'],
    ['fd_close', 'i'],
    ['fd_datasync', 'i'],
    ['fd_fdstat_get', 'ii'],
    ['fd_fdstat_set_flags', 'ii'],
    ['fd_fdstat_set_rights', 'ill'],
    ['fd_filestat_get', 'ii'],
    ['fd_filestat_set_size', 'il'],
    ['fd_filestat_set_times', 'illi'],
    ['fd_pread', 'iiili'],
    ['fd_prestat_get', 'ii'],
    ['fd_prestat_dir_name', 'iii'],
    ['fd_pwrite', 'iiili'],
    ['fd_read', 'iiii'],
    ['fd_readdir', 'iiili'],
    ['fd_renumber', 'ii'],
    ['fd_seek', 'ilii'],
    ['fd_sync', 'i'],
    ['fd_tell', 'ii'],
    ['fd_write', 'iiii'],
    ['path_create_directory', 'iii'],
    ['path_filestat_get', 'iiiii'],
    ['path_filestat_set_times', 'iiiilli'],
    ['path_link', 'iiiiiii'],
    ['path_open', 'iiiiillii'],
    ['path_readlink', 'iiiiii'],
    ['path_remove_directory', 'iii'],
    ['path_rename', 'iiiiii'],
    ['path_symlink', 'iiiii'],
    ['path_unlink_file', 'iii'],
    ['poll_oneoff', 'iiii'],
    ['proc_exit', 'i'],
    ['proc_raise', 'i'],
    ['random_get', 'ii'],
    ['sched_yield', ''],
    ['sock_accept', 'iii'],
    ['sock_recv', 'iiiiii'],
    ['sock_send', 'iiiii'],
    ['sock_shutdown', 'ii']
])

export function wasiBindings(names) {
    if (!Array.isArray(names) || new Set(names).size !== names.length)
        throw Error('Invalid WASI declarations')
    return names.map((name) => {
        if (!preview1.has(name)) throw Error('Unknown WASI call')
        return {
            name: 'app::wasi_' + name,
            params: Array.from(preview1.get(name), (code) => (code === 'i' ? 'i32' : 'i64')),
            results: name === 'proc_exit' ? [] : ['i32']
        }
    })
}

// The Wasmtime 52 command adapter requests fresh 64 KiB pages for its stack
// and state. A separate memory.grow leaves Rattle's heap cursor behind.
function component(dir, text, adapter) {
    const map = text.match(/\(export "rattle_map" \(func (\$[^)]+)\)\)/)
    if (!map) throw Error('A WASI component needs the Rattle page allocator')
    const wat = join(dir, 'command.wat')
    const core = join(dir, 'command.wasm')
    const shim = join(dir, 'adapter.wasm')
    const output = join(dir, 'component.wasm')
    const alloc = `
      (func (export "cabi_realloc") (param $ptr i32) (param $old i32)
          (param $align i32) (param $bytes i32) (result i32)
        (local $allocation i32)
        (if (i32.or (local.get $ptr) (local.get $old)) (then unreachable))
        (if (i32.ne (local.get $bytes) (i32.const 65536)) (then unreachable))
        (if (i32.gt_u (local.get $align) (i32.const 65536)) (then unreachable))
        (local.set $allocation (i32.wrap_i64 (call ${map[1]} (i64.const 65536))))
        (if (i32.eqz (local.get $allocation)) (then unreachable))
        (local.get $allocation)))`
    writeFileSync(wat, text.trimEnd().slice(0, -1) + alloc)
    writeFileSync(shim, adapter)
    execFileSync('wat2wasm', [wat, '-o', core], { timeout: 15000 })
    const tools = (...args) => execFileSync('wasm-tools', args, { timeout: 30000, stdio: 'pipe' })
    const version = tools('--version').toString().trim()
    tools('component', 'new', core, '--adapt', 'wasi_snapshot_preview1=' + shim, '-o', output)
    tools('validate', output)
    const wit = tools('component', 'wit', output)
    if (!wit.toString().includes('export wasi:cli/run@0.2.12;')) throw Error('Expected a WASI 0.2.12 command')
    return { bytes: readFileSync(output), wit, version }
}

export function toWasi(bytes, names = []) {
    return buildCommand(bytes, names).wasi
}

export function buildCommand(bytes, names, adapter) {
    const allowed = new Map(wasiBindings(names).map((binding, i) => [binding.name, names[i]]))
    const dir = mkdtempSync(join(tmpdir(), 'rattle-wasi-'))
    try {
        const input = join(dir, 'input.wasm')
        const wat = join(dir, 'input.wat')
        const outputWat = join(dir, 'output.wat')
        const output = join(dir, 'output.wasm')
        writeFileSync(input, bytes)
        execFileSync('wasm2wat', ['--generate-names', input, '-o', wat], { timeout: 15000 })
        let text = readFileSync(wat, 'utf8')
        const imports = [
            ...text.matchAll(/\(import "([^"]+)" "([^"]+)" \(func (\$[^ )]+) \(type [^)]+\)\)\)/g)
        ]
        const required = ['abort', 'trap', 'remainder']
        if (
            required.some((name, i) => imports[i]?.[1] !== 'rattle' || imports[i][2] !== name) ||
            imports
                .slice(3)
                .some((m) =>
                    m[1] === 'ffi'
                        ? !allowed.has(m[2])
                        : m[1] !== 'sys' || !['write', 'report'].includes(m[2])
                ) ||
            imports.filter((m) => m[1] === 'ffi').length !== allowed.size ||
            new Set(imports.map((m) => m[2])).size !== imports.length
        )
            throw Error('Unsupported imports')
        const [abort, trap, remainder] = imports.map((m) => m[3])
        const write = imports.find((m) => m[2] === 'write')?.[3] ?? '$write_adapter'
        const report = imports.find((m) => m[2] === 'report')?.[3] ?? '$report_adapter'
        if (
            text
                .split(imports[2][0])
                .join('')
                .split(/\s+|[()]/)
                .includes(remainder)
        )
            throw Error('Unsupported live imports')
        const start = text.match(/\(export "_start" \(func (\$[^)]+)\)\)/)
        if (!start) throw Error('Missing start function')
        const raw = new Map()
        for (const match of imports) {
            if (match[1] === 'ffi') {
                const name = allowed.get(match[2])
                raw.set(name, match[3])
                text = text.replace(match[0], () =>
                    match[0].replace('"ffi" "' + match[2] + '"', '"wasi_snapshot_preview1" "' + name + '"')
                )
            } else text = text.replace(match[0], '')
        }
        // WASI has no callback table in its host interface
        text = text.replace(/\(export "callbacks" \(table [^)]+\)\)/, '')
        const exit = raw.get('proc_exit') ?? '$exit_wasi'
        const writer = raw.get('fd_write') ?? '$write_wasi'
        // The generator reserves page zero. Use its first 12 bytes for one iovec and the write count
        if (!raw.has('fd_write'))
            text = text.replace(
                '(module',
                '(module (import "wasi_snapshot_preview1" "fd_write" (func $write_wasi (param i32 i32 i32 i32) (result i32)))'
            )
        if (!raw.has('proc_exit'))
            text = text.replace(
                '(module',
                '(module (import "wasi_snapshot_preview1" "proc_exit" (func $exit_wasi (param i32)))'
            )
        text =
            text.replace(start[0], '').trimEnd().slice(0, -1) +
            `
          (func ${abort} (param i32) i32.const 1 call ${exit} unreachable)
          (func ${trap} (param i32 i32) unreachable)
          (func ${report} (param i64 i64) (result i64)
            i64.const 2 local.get 0 local.get 1 call ${write})
          (func ${write} (param $fd i64) (param $ptr i64) (param $len i64) (result i64)
            local.get $fd i64.const 1 i64.sub i64.const 1 i64.gt_u if unreachable end
            local.get $ptr i64.const 65536 i64.lt_u if unreachable end
            local.get $ptr i64.const 268435456 i64.gt_u if unreachable end
            local.get $len memory.size i64.extend_i32_u i64.const 16 i64.shl
              local.get $ptr i64.sub i64.gt_u if unreachable end
            local.get $ptr memory.size i64.extend_i32_u i64.const 16 i64.shl i64.gt_u if unreachable end
            i32.const 0 local.get $ptr i32.wrap_i64 i32.store
            i32.const 4 local.get $len i32.wrap_i64 i32.store
            local.get $fd i32.wrap_i64 i32.const 0 i32.const 1 i32.const 8 call ${writer}
            if i64.const -1 return end
            i32.const 8 i64.load32_u local.get $len i64.gt_u if unreachable end
            i32.const 8 i64.load32_u)
          (func (export "_start") call ${start[1]} i32.const 255 i32.and call ${exit} unreachable))`
        writeFileSync(outputWat, text)
        execFileSync('wat2wasm', [outputWat, '-o', output], { timeout: 15000 })
        return {
            wasi: readFileSync(output),
            component: adapter ? component(dir, text, adapter) : null
        }
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}
