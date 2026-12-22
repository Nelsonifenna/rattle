import { readFileSync as read } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'

export function archiveIdentity(root, node) {
    const digest = (name) =>
        createHash('sha256')
            .update(read(join(root, name)))
            .digest('hex')
    const inputs = [
        'compiler',
        'generator',
        'host.mjs',
        'REVISION',
        ...['core', 'os', 'access', 'global', 'alloc', 'heap', 'std'].flatMap((name) =>
            ['rtm', 'interface', 'codegen-interface', 'object'].map((ext) => name + '.' + ext)
        )
    ]
    const inventory = inputs.map((name) => digest('stage/' + name) + '  ' + name + '\n').join('')
    assert.equal(read(join(root, 'stage/SHA256SUMS'), 'utf8'), inventory, 'Changed stage inventory')
    assert.equal(digest('host.mjs'), digest('stage/host.mjs'), 'Changed host')
    assert.equal(digest('REVISION'), digest('stage/REVISION'), 'Changed stage revision')
    assert.match(node, /^v24\.\d+\.\d+$/)
    assert.equal(read(join(root, 'NODE_VERSION'), 'utf8'), node + '\n', 'Changed comparison runtime')
    return {
        revision: read(join(root, 'REVISION'), 'utf8').trim(),
        compiler: digest('stage/compiler'),
        generatorBinary: digest('stage/generator'),
        generatorBase: 'eddf482896cb6552ec5566c951a60f856d181f8c',
        stage: digest('stage/SHA256SUMS'),
        node,
        driver: digest('driver.mjs'),
        inspector: digest('inspect.mjs'),
        proof: 'unchecked',
        flags: ['--library-crates', 'core,os,access,heap,global,alloc,std'],
        limits: { stackBytes: 8388608, memoryBytes: 268435456, outputBytes: 1048576, timeoutMs: 10000 },
        host: digest('host.mjs'),
        browser: digest('index.html'),
        wasiAdapter: digest('wasi.mjs')
    }
}
