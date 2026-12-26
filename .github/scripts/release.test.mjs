import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'

const repo = resolve(import.meta.dirname, '../..')

function render(input) {
    const result = spawnSync('awk', ['-f', '.github/scripts/open-antt.awk'], {
        cwd: repo,
        input,
        encoding: 'utf8'
    })
    if (result.error) throw result.error
    return result
}

test('List each open AnTT row once in the release notes', () => {
    const source = readFileSync(resolve(repo, 'antt/docs/soundness-record.md'), 'utf8')
    const expected = [...source.matchAll(/^\| (\S+) \| .* \| [FSNQ] \| open\b/gm)].map(match => match[1])
    const result = render(source)
    assert.equal(result.status, 0, result.stderr)
    const actual = result.stdout.match(/\b[A-Z]\d[0-9a-z-]*\b/g) ?? []
    assert.deepEqual(actual.sort(), expected.sort())
})

test('Keep the issue history and prose out of the list', () => {
    const record = [
        '- C1, what still fails',
        '| C1 | Dec 1 | a step | F | open (listed) |',
        '| C2 | Dec 2 | another step | F | Dec 3 |',
        '| N3 | Dec 3 | an extension | F | open (listed) |',
        '| E4 | Dec 3 | a name | S | open |',
        '| E5 | Dec 3 | an import | N | open |',
        '| A6 | Dec 3 | a query | Q | open |'
    ].join('\n')
    const result = render(record)
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /C1, N3/)
    assert.doesNotMatch(result.stdout, /C2|a step|what still fails/)
    for (const bad of ['', record + '\n' + record, record.replace('| E5 |', '| ? |')]) {
        assert.equal(render(bad).status, 1)
    }
})

test('Attest and publish the same eight release files', () => {
    const workflow = readFileSync(resolve(repo, '.github/workflows/release.yml'), 'utf8')
    const assets = ['rattle-linux-x86_64.tar.gz', 'SHA256SUMS',
        'rattle-tolk-linux-x86_64.tar.gz', 'SHA256SUMS.tolk', 'verification-summary.json',
        'rattle-wasm-linux-x86_64.tar.gz', 'SHA256SUMS.wasm', 'wasm-summary.json']
    const words = text => text.replaceAll('\\\n', ' ').trim().split(/\s+/)
    const subjects = workflow.split('subject-path: |\n')[1].split('\n      - name:')[0]
    const publish = workflow.split('gh release create "$TAG" ')[1].split('--verify-tag')[0]
    assert.deepEqual(words(subjects), assets)
    assert.deepEqual(words(publish), assets)
    assert.ok(workflow.includes('open-antt.awk source/antt/docs/soundness-record.md'))
    assert.ok(workflow.includes('$open_rows'))
    assert.ok(workflow.includes('proof: unchecked'))
})
