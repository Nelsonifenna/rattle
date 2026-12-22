import { Address, beginCell, storeShardAccount } from '@ton/core'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { base, digest, json } from './proof.ts'
import { parseUnique } from './json.ts'
import { ToolError } from './types.ts'
import type { LoadedCase, Emulator, RawStep } from './snapshot-types.ts'

export function initialShard(c: LoadedCase, clock: number) {
    const a = c.spec.account
    return beginCell()
        .store(
            storeShardAccount({
                lastTransactionHash: 0n,
                lastTransactionLt: 0n,
                account: {
                    addr: Address.parse(a.address),
                    storageStats: { used: { cells: 0n, bits: 0n }, storageExtra: null, lastPaid: clock },
                    storage: {
                        lastTransLt: 0n,
                        balance: { coins: BigInt(a.balance) },
                        state: { type: 'active', state: { code: c.code, data: c.data } }
                    }
                }
            })
        )
        .endCell()
}

export function runActon(c: LoadedCase, emulator: Emulator) {
    const binary = spawnSync('which', ['acton'], { encoding: 'utf8' }).stdout?.trim()
    const pins = json(join(base, 'fixtures/baseline.json'))
    if (!binary || digest(binary) !== pins.actonSha256)
        throw new ToolError(5, 'ACTON_VERSION', 'Expected the pinned Acton executable')
    const cwd = mkdtempSync(join(tmpdir(), 'snapshot-'))
    function acton(...args: string[]) {
        const r = spawnSync(binary!, args, { cwd, encoding: 'utf8', timeout: 120000 })
        if (r.status !== 0) throw new ToolError(5, 'ACTON_FAILED', [r.error, r.stderr, r.stdout].join(' '))
        return r.stdout.trim()
    }
    try {
        const version = acton('--version')
        if (!version.startsWith('acton ' + emulator.acton + ' '))
            throw new ToolError(5, 'ACTON_VERSION', version)
        acton('new', 'skeleton', '--template', 'empty', '--name', 'skeleton')
        renameSync(join(cwd, 'skeleton/.acton'), join(cwd, '.acton'))
        rmSync(join(cwd, 'skeleton'), { recursive: true })
        mkdirSync(join(cwd, 'tests'))
        writeFileSync(
            join(cwd, 'Acton.toml'),
            `[package]
name = "snapshot"
description = "Local snapshot"
license = "Apache-2.0"
version = "0.1.0"
[toolchain]
acton = "1.2.1"
[import-mappings]
acton = ".acton"
stdlib = ".acton/tolk-stdlib"
`
        )
        const clock = c.spec.clock ?? emulator.clock
        const shard = initialShard(c, clock)
        writeFileSync(join(cwd, 'initial.boc'), shard.toBoc())
        const calls = c.spec.messages.map((m, i) => {
            writeFileSync(join(cwd, i + '.boc'), c.bodies[i].toBoc())
            return `step(address("${Address.parse(m.sender)}"), pool, ${m.value}, ${m.bounce ? 'BounceMode.Only256BitsOfBody' : 'BounceMode.NoBounce'}, "${i}.boc");`
        })
        writeFileSync(
            join(cwd, 'tests/run.test.tolk'),
            `import "@acton/emulation/network"
import "@acton/emulation/testing"
import "@acton/types/transaction"
import "@acton/boc"
import "@acton/fs"

fun step(sender: address, pool: address, amount: coins, bounce: BounceMode, path: string) {
    val body = boc.decode(fs.readBytes(path)!)!;
    val msg = createMessage({bounce, value: amount, dest: pool, body});
    val cursor = testing.createTraceIterationCursor(sender, msg);
    cursor.executeN(1);
    cursor.close();
}
get fun \`test snapshot\`() {
    testing.setNow(${clock});
    testing.setRandomSeed(${emulator.seed});
    val pool = address("${Address.parse(c.spec.account.address)}");
    testing.setShardAccount(pool, TlbShardAccount.fromCell(boc.decode(fs.readBytes("initial.boc")!)!));
    assert (fs.writeBytes("config.boc", boc.encode(testing.getConfig().toLowLevelDict()!))) throw 400;
    ${calls.join('\n    ')}
}`
        )
        acton('test', '--save-test-trace', 'traces', '--no-studio-reporting', '--fuzz-seed', '42')
        const files = readdirSync(join(cwd, 'traces')).filter((f) => f.endsWith('_trace.json'))
        const fail = () => {
            throw new ToolError(5, 'TRACE_INCOMPLETE', c.spec.id)
        }
        if (files.length !== 1) fail()
        const trace = parseUnique(readFileSync(join(cwd, 'traces', files[0]), 'utf8')) as any
        if (trace.name !== 'test snapshot' || trace.failed_messages?.length || trace.skipped_traces_count)
            fail()
        const steps: RawStep[] = trace.traces.map((t: any) => {
            if (t.transactions.length !== 1 || t.failed_messages?.length || t.skipped_traces_count) fail()
            const { lt, raw_transaction, shard_account_before, shard_account, actions } = t.transactions[0]
            return { lt, raw_transaction, shard_account_before, shard_account, actions }
        })
        return {
            steps,
            configSha256: digest(join(cwd, 'config.boc')),
            metadata: {
                version,
                actonSha256: pins.actonSha256,
                initialShard: shard.hash().toString('hex'),
                lastPaid: String(clock),
                lastLt: '0',
                usedBits: '0',
                usedCells: '0'
            }
        }
    } finally {
        rmSync(cwd, { recursive: true, force: true })
    }
}
