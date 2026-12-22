import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export function toWasi(bytes) {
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
            imports.slice(3).some((m) => m[1] !== 'sys' || !['write', 'report'].includes(m[2])) ||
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
        for (const match of imports) text = text.replace(match[0], '')
        // The generator reserves page zero. Use its first 12 bytes for one iovec and the write count
        text = text.replace(
            '(module',
            `(module
          (import "wasi_snapshot_preview1" "proc_exit" (func $exit_wasi (param i32)))
          (import "wasi_snapshot_preview1" "fd_write" (func $write_wasi (param i32 i32 i32 i32) (result i32)))`
        )
        text =
            text.replace(start[0], '').trimEnd().slice(0, -1) +
            `
          (func ${abort} (param i32) i32.const 1 call $exit_wasi unreachable)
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
            local.get $fd i32.wrap_i64 i32.const 0 i32.const 1 i32.const 8 call $write_wasi
            if i64.const -1 return end
            i32.const 8 i64.load32_u local.get $len i64.gt_u if unreachable end
            i32.const 8 i64.load32_u)
          (func (export "_start") call ${start[1]} i32.const 255 i32.and call $exit_wasi unreachable))`
        writeFileSync(outputWat, text)
        execFileSync('wat2wasm', [outputWat, '-o', output], { timeout: 15000 })
        return readFileSync(output)
    } finally {
        rmSync(dir, { recursive: true, force: true })
    }
}
