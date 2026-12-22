import { Address, beginCell, Cell } from '@ton/core'
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const root = process.argv[2],
    out = process.argv[3]
const pools = [
    [
        'USDT',
        'EQD5YuJf-K-XPiBqLpEyIo3DdK-tjv6oX6MYPqy9kjsonEqf',
        113503920,
        '943be36a6bffb0261993baf7d4b06e85fd1b33adc004303d598fbaf2ce935603',
        '42db69751fa2110f517836ab642d4d6feb3d38da640674c0752b3c9e5b6e7726',
        '880262'
    ],
    [
        'CELL',
        'EQBLwUeAVonchmm7pm6PIhVixrguuV4mRhqldr59H7V9RTwM',
        113503928,
        'a66cd77009c781f5fe7752f531ba5516d57142814ab466c6cd02215ad2d16386',
        'b05107a7d5c6d9dad4c5e6c845f9d35018bcaf35e020c9274626eca91f9df6db',
        '339612577511599'
    ],
    [
        'LONG',
        'EQCnM9UmJqTVvrohVXsuxMSDARcscI9yPWxkEsL6ueyiWSYI',
        113503937,
        '5c14a403540b8ef662b95d40d6f9d5b3e6e70b9f50330a28d70dba408728b6a0',
        'd599314fb2d9ab3609c32cb921b36b886d36f366eaf04c5ab7bf6414a25eea0d',
        '919423277191051'
    ],
    [
        'KABAN',
        'EQBdbJcIyWtH3xYAocniQWcImMxluZw4pC-EaiCpI2N6RSNo',
        113503945,
        '211c9b74c59ea67bad6de44481cca809881336de141f9d0f40286a59c48ac582',
        'c1583f9ef3b30c9799938ecce0056af57765f3c4ec7c1919b34348c451af43c8',
        '1575825708858874'
    ]
]
if (!root || !out || pools.some(([id]) => !existsSync(join(root, id + '.json')))) {
    console.error('BLOCKED: supply the four original TON Center responses and a fresh output directory')
    process.exit(5)
}
const sdk = resolve(process.env.SDK ?? 'node_modules/moon10')
assert.equal(JSON.parse(readFileSync(join(sdk, 'package.json'))).version, '3.0.0')
const load = (name) => import(pathToFileURL(join(sdk, 'dist', name + '.js')))
const { encodeSwap } = await load('codec/cpmm')
const { parseCpmmPool } = await load('state/storage')
const { swapOutput } = await load('math/cpmm')
const { cpmmSwapTonGas } = await load('core/gas')
const client = Address.parse('EQDOxvI1qH6xik67VbRXzPgDTH2LRATgAH7FhMWXb3U8Sl1u')
const sha = (b) => createHash('sha256').update(b).digest('hex')
mkdirSync(out, { mode: 0o700 })
for (const file of ['main.rt', 'decoder.mjs', 'rule/src/lib.rt'])
    copyFileSync(join(import.meta.dirname, file), join(out, file.split('/').pop()))
function boc(file, bytes) {
    writeFileSync(join(out, file), bytes)
    return { file, sha256: sha(bytes), hash: Cell.fromBoc(bytes)[0].hash().toString('hex') }
}
const cases = pools.map(([id, address, block, hash, digest, expected]) => {
    const bytes = readFileSync(join(root, id + '.json'))
    assert.equal(sha(bytes), digest, id + ' capture')
    const s = JSON.parse(bytes).result
    assert.equal(s.state, 'active')
    assert.equal(s.block_id.seqno, block)
    const code = boc(id + '-code.boc', Buffer.from(s.code, 'base64'))
    const data = boc(id + '-data.boc', Buffer.from(s.data, 'base64'))
    assert.equal(code.hash, '2d2bea0e2a772d6f2d5dcff2fb5179d2c749fba292de2173fdaa5631c2ccb7fb')
    assert.equal(data.hash, hash)
    const pool = parseCpmmPool(Cell.fromBase64(s.data))
    const { lpFeeBps, protocolFeeBps } = pool
    let { x, y } = pool.reserves
    const messages = [1000000000n, 1234567891n, 1234567891n, 100000000n, 5000000123n, 1000000000n].map(
        (amountIn, i) => {
            const quote = swapOutput({ amountIn, reserveIn: x, reserveOut: y, lpFeeBps, protocolFeeBps })
            const minOut = i === 1 ? quote.amountOut + 1n : i === 2 ? quote.amountOut : 0n
            if (i === 2) assert.equal(String(minOut), expected)
            if (minOut <= quote.amountOut) {
                x = quote.newReserveIn
                y = quote.newReserveOut
            }
            const queryId = BigInt(i + 1)
            const body = beginCell()
                .storeUint(0xfa45056b, 32)
                .storeUint(queryId, 64)
                .storeCoins(amountIn)
                .storeAddress(client)
                .storeCoins(minOut)
                .storeUint(0, 2)
                .endCell()
            assert(body.equals(encodeSwap({ queryId, swapAmount: amountIn, excess: client, minOut })))
            return {
                sender: client.toRawString(),
                destination: address,
                value: String(cpmmSwapTonGas(amountIn).attach),
                bounce: true,
                body: boc(id + '-' + queryId + '.boc', body.toBoc())
            }
        }
    )
    return {
        id,
        clock: s.sync_utime,
        account: {
            network: 'mainnet',
            type: s.state,
            address,
            balance: s.balance,
            code,
            data,
            origin: {
                source: 'TON Center getAddressInformation SHA-256 ' + digest,
                capturedAt: new Date(s.sync_utime * 1000).toISOString(),
                block: JSON.stringify(s.block_id),
                lastTransaction: JSON.stringify(s.last_transaction_id)
            }
        },
        messages
    }
})
writeFileSync(
    join(out, 'snapshot.json'),
    JSON.stringify(
        {
            profile: 'ton-snapshot-v1',
            schema: 1,
            emulator: { acton: '1.2.1', clock: cases[0].clock, seed: '42' },
            model: 'main.rt',
            rule: 'lib.rt',
            decoder: 'decoder.mjs',
            cases,
            assumptions: [
                'Use the RPC response at sync_utime without a block proof',
                'Assume enough gas for a GRAM to Jetton swap without continuations',
                'Use a synthetic sender and storage metadata',
                'Stop at outgoing messages and leave delivery and native fees unchecked'
            ]
        },
        null,
        2
    )
)
