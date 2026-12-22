import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { assertions } from '../src/getters.ts'
import { loadManifest } from '../src/manifest.ts'
import { resolveSchema } from '../src/abi.ts'
import { prepareActon, testActon } from '../src/acton.ts'
import { generate } from '../src/generate.ts'
import { readCase, actions, junitCases } from '../src/trace.ts'
import { compareCase } from '../src/compare.ts'
import { encodeFields } from '../src/wire.ts'
import { json, lockChanges, save } from '../src/proof.ts'
import { artifacts } from '../src/evidence.ts'
import { ToolError } from '../src/types.ts'
import { prependRootFields } from './compat/json.ts'
import { pairComposition } from './compat/settlement-proof.ts'

const reason = (code: string) => (e: unknown) => e instanceof ToolError && e.code === code
const temp = mkdtempSync(join(tmpdir(), 'tolk validation '))
test.after(() => rmSync(temp, { recursive: true, force: true }))
const project = 'examples/pair',
    m = loadManifest(project)
test('Fixture edits preserve duplicate keys and change only the root object', () => {
    const source = ' \n{ "schema":1, "nested":{"schema":2}, "text":"{" }'
    assert.equal(
        prependRootFields(source, '"schema":999'),
        ' \n{"schema":999, "schema":1, "nested":{"schema":2}, "text":"{" }'
    )
    assert.equal(prependRootFields('{ }', '"unexpected":true'), '{"unexpected":true }')
    assert.throws(() => prependRootFields('[{}]', '"schema":1'), /Expected a JSON object/)
})
test('Only a checked S1 for both contracts covers the exchange', () => {
    const scope = json('research/accounting/pair/verification/scope.json')
    const report = {
        traceCheck: 'matched',
        modelProof: 'proved',
        stages: { prove: 'completed' },
        obligations: { desk: ['S1'], totals: ['S1'] }
    }
    assert.equal(pairComposition(report, scope), 'model-proved')
    assert.equal(pairComposition({ ...report, modelProof: 'unproved' }, scope), 'trace-only')
    for (const name of ['Desk', 'Totals']) {
        const partial = structuredClone(scope)
        partial[name].S1 = partial[name].S1.replace(' completion', '')
        assert.equal(pairComposition(report, partial), 'trace-only')
        delete partial[name].S1
        assert.equal(pairComposition(report, partial), 'trace-only')
    }
})
test('Review changes to the lock before losing the old values', () => {
    const before = { definitions: { 'src/main.rt': 'abc' }, scope: { desk: ['S1'] } }
    const after = { definitions: { 'src/main.rt': 'def' }, scope: { totals: ['S1'] } }
    assert.deepEqual(lockChanges(before, after), [
        { path: ['definitions', 'src/main.rt'], before: 'abc', after: 'def' },
        { path: ['scope', 'desk'], before: ['S1'], after: null },
        { path: ['scope', 'totals'], before: null, after: ['S1'] }
    ])
    assert.deepEqual(lockChanges(before, before), [])
})
test('Validate project and resolved interface schemas', () => {
    const ajv = new Ajv2020({ strictRequired: false, allowUnionTypes: true })
    for (const [name, files] of [
        ['manifest', ['examples/single/rattle-tolk.json', 'examples/pair/rattle-tolk.json']],
        ['resolved', ['fixtures/counter.schema.json', 'examples/pair/verification/generated/schema.json']]
    ] as const) {
        const valid = ajv.compile(json('schemas/' + name + '.schema.json'))
        for (const f of files) {
            assert(valid(json(f)), JSON.stringify(valid.errors))
            assert(!valid({ ...json(f), extra: true }))
        }
    }
})
test('Reject repeated keys, duplicate cases and undeclared senders', () => {
    const path = join(temp, 'rattle-tolk.json')
    writeFileSync(path, '{"schema":1,"schema":1}')
    assert.throws(() => loadManifest(temp), reason('MANIFEST_DUPLICATE_KEY'))
    save(path, { ...m, cases: [m.cases[0], m.cases[0]] })
    assert.throws(() => loadManifest(temp), reason('MANIFEST_CASE_ID'))
    const bad = structuredClone(m)
    bad.cases[0].roots[0].from = 'unknown'
    save(path, bad)
    assert.throws(() => loadManifest(temp), reason('MANIFEST_ROLE'))
})
test('T11 rejects build cycles with the complete path', () => {
    const p = join(temp, 'cycle')
    cpSync(project, p, { recursive: true, filter: (f) => !f.includes('.rattle-tolk') })
    const t = join(p, 'Acton.toml')
    writeFileSync(
        t,
        readFileSync(t, 'utf8')
            .replace('depends = []', 'depends = ["Relay"]')
            .replace('depends = []', 'depends = ["Counter"]')
    )
    assert.throws(() => prepareActon(p, join(temp, 'bad')), /Counter -> Relay -> Counter/)
})
test('A declared exit of 300 reaches model comparison on a duplicate request', () => {
    const project = join(temp, 'exit-300')
    cpSync('examples/single', project, { recursive: true, filter: (p) => !p.endsWith('.rattle-tolk') })
    for (const file of ['contracts/Counter.tolk', 'tests/flow.test.tolk']) {
        const path = join(project, file)
        writeFileSync(path, readFileSync(path, 'utf8').replace('402', '300'))
    }
    const manifest = loadManifest(project)
    const item = manifest.cases[0]
    const build = prepareActon(project, join(temp, 'imported-build'), manifest)
    const schema = resolveSchema(build, manifest)
    const counter = schema.contracts[0]
    assert.ok(counter.errors.includes(300))
    testActon(build)
    const hashes = artifacts(build, schema, true)
    const observations = readCase(build, item, manifest)
    function check(exit: number) {
        return compareCase(
            item,
            manifest,
            schema,
            observations,
            ({ state, sender }) => {
                const next = encodeFields(counter.storage[1], {
                    owner: sender.toRawString(),
                    last: '1',
                    n: '7'
                })
                return state.equals(next)
                    ? { decision: 1, exit, next: state, sends: [] }
                    : { decision: 0, exit: 0, next, sends: [] }
            },
            hashes
        )
    }
    assert.deepEqual(check(300), { transactions: 4, steps: 2 })
    assert.throws(() => check(301), reason('MODEL_REPLY'))
    assert.throws(() => check(403), reason('EXIT_MISMATCH'))
    const raw = observations.at(-1)!.raw
    const d = raw.description
    if (d.type !== 'generic' || d.computePhase.type !== 'vm') assert.fail()
    const vm = d.computePhase
    const reject = (exitCode: number) =>
        actions({ ...raw, description: { ...d, computePhase: { ...vm, exitCode } } }, null)
    for (const exit of [256, 399, 65535]) assert.deepEqual(reject(exit), [])
    for (const exit of [-14, 255, 65536]) assert.throws(() => reject(exit), reason('COMPUTE_FAILED'))
})

test('T10, T12 and T13 validate live artifacts and reject altered evidence', () => {
    const b = prepareActon(project, join(temp, 'copy'), m)
    const s = resolveSchema(b, m)
    generate(project, s, true)
    const swap = structuredClone(s)
    const fields = swap.contracts[1].storage[1]
    assert.equal(fields[0][1], fields[2][1])
    ;[fields[0], fields[2]] = [fields[2], fields[0]]
    assert.throws(
        () => generate(project, swap, true),
        (e: unknown) =>
            e instanceof ToolError &&
            e.code === 'GENERATED_DRIFT' &&
            (e.details.layouts as any[]).some(
                (row) => row.before.name === 'owner' && row.after.name === 'lastDest'
            )
    )
    generate(project, s, true)
    const abi = join(b, 'abi/Counter.json'),
        a = json(abi)
    const change = (fn: (d: any) => void) => {
        const d = structuredClone(a)
        fn(d)
        save(abi, d)
        assert.throws(() => resolveSchema(b, m), reason('UNSUPPORTED'))
    }
    change((d) => delete d.storage)
    for (const exit of [255, 65536]) change((d) => (d.thrown_errors[0].err_code = exit))
    change((d) => (d.unique_types[9].n = 16))
    change((d) => (d.declarations[1].fields[1].ty_idx = 999))
    change((d) =>
        d.declarations[1].fields.push(
            ...Array.from({ length: 3 }, (_, i) => ({ name: 'owner' + i, ty_idx: 7 }))
        )
    )
    change((d) => (d.declarations[0].custom_pack = true))
    change((d) => d.incoming_messages.push(d.incoming_messages[0]))
    change((d) => (d.abi_schema_version = '2'))
    const renumber = structuredClone(a)
    renumber.unique_types.push(renumber.unique_types[12])
    renumber.unique_types[12] = { kind: 'void' }
    renumber.declarations[0].ty_idx = renumber.incoming_messages[0].body_ty_idx = 14
    save(abi, renumber)
    assert.deepEqual(resolveSchema(b, m), s)
    save(abi, a)
    testActon(b)
    artifacts(b, s, true)
    const traceCode = join(b, 'traces/contracts/Counter.json')
    const originalCode = json(traceCode)
    save(traceCode, { ...originalCode, code_boc64: json(join(b, 'Relay.json')).code_boc64 })
    assert.throws(() => artifacts(b, s, true), reason('CODE_HASH'))
    save(traceCode, originalCode)
    artifacts(b, s, true)
    const c = m.cases[2],
        rows = readCase(b, c, m)
    assert.equal(rows.length, 6)
    const path = join(b, 'traces/test_relay_bounce_trace.json'),
        original = json(path)
    writeFileSync(
        path,
        prependRootFields(JSON.stringify(original), '"skipped_traces_count":1,"skipped_traces_count":0')
    )
    assert.throws(() => readCase(b, c, m), reason('TRACE_INVALID'))
    save(path, original)
    function corrupt(fn: (t: any[]) => void, code: string) {
        const bad = structuredClone(original)
        fn(bad.traces[3].transactions)
        save(path, bad)
        assert.throws(() => readCase(b, c, m), reason(code))
        save(path, original)
        assert.equal(readCase(b, c, m).length, 6)
    }
    corrupt((t) => t.pop(), 'TRACE_GRAPH')
    corrupt((t) => (t[1].parent_transaction = '1'), 'TRACE_GRAPH')
    corrupt((t) => t.push(t[2]), 'TRACE_GRAPH')
    corrupt((t) => (t[0].raw_transaction = 'bad'), 'TRACE_BOC')
    const r = rows[3].raw,
        d = r.description
    if (d.type !== 'generic') assert.fail()
    assert.throws(
        () =>
            actions(
                { ...r, description: { ...d, actionPhase: { ...d.actionPhase!, success: false } } },
                null
            ),
        reason('ACTION_FAILED')
    )
    assert.throws(
        () =>
            actions(
                { ...r, description: { ...d, computePhase: { type: 'skipped', reason: 'no-gas' } } },
                null
            ),
        reason('COMPUTE_SKIPPED')
    )
    assert.throws(
        () => actions({ ...r, description: { ...d, bouncePhase: { type: 'negative-funds' } } }, null),
        reason('BOUNCE_FAILED')
    )
    assert.throws(
        () => readCase(b, c, { ...m, limits: { ...m.limits, transactionsPerCase: 5 } }),
        reason('RESOURCE_LIMIT')
    )
    const xml = join(b, 'junit', readdirSync(join(b, 'junit'))[0])
    const special = { ...c, test: `test a & b <'"> &amp;` }
    save(path, { ...original, name: special.test })
    const suite = readFileSync(xml, 'utf8').replace(c.test, 'test a &amp; b &lt;&apos;&quot;&gt; &amp;amp;')
    writeFileSync(xml, suite)
    assert.equal(readCase(b, special, m).length, 6)
    writeFileSync(xml, suite.replace('&amp; b &lt;', '&#38; b &#x3c;'))
    assert.equal(readCase(b, special, m).length, 6)
    for (const point of ['&#0;', '&#xD800;', '&#x110000;', '&#X26;', '&#x;']) {
        writeFileSync(xml, suite.replace('&amp;', point))
        assert.throws(() => readCase(b, special, m), reason('JUNIT_INVALID'))
    }
    writeFileSync(xml, suite.replace('<testsuites ', '<!DOCTYPE testsuites><testsuites '))
    assert.throws(() => readCase(b, special, m), reason('JUNIT_INVALID'))
    writeFileSync(xml, '<testsuites/>')
    assert.throws(() => readCase(b, c, m), reason('JUNIT_CASE'))
})

test('Reconcile every JUnit total before reporting an assertion', () => {
    const dir = mkdtempSync(join(temp, 'junit '))
    const xml = join(dir, 'results.xml')
    assert.throws(() => junitCases(join(dir, 'missing')), { code: 'TRACE_MISSING', exit: 5 })
    assert.throws(() => junitCases(dir), reason('JUNIT_CASE'))
    const clean =
        '<testsuites tests="2" failures="0" errors="0">' +
        '<testsuite tests="1" failures="0" errors="0" disabled="0"><testcase name="first"/></testsuite>' +
        '<testsuite tests="1" failures="0" errors="0" disabled="0"><testcase name="second"/></testsuite></testsuites>'
    const read = (text: string) => {
        writeFileSync(xml, text)
        return junitCases(dir)
    }
    for (const change of [
        clean.replace('<testcase ', '<testcase status="notrun" result="suppressed" '),
        clean.replace('<testcase ', '<testcase result="suppressed" '),
        clean.replace(
            '</testsuite>',
            '<testsuite tests="1"><testcase name="lost"><failure/></testcase></testsuite></testsuite>'
        ),
        clean.replace('tests="2"', 'tests="1"'),
        clean.replace('tests="1"', 'tests="2"'),
        clean.replace('disabled="0"', 'disabled="1"'),
        clean.replace('errors="0"', 'errors="-1"'),
        clean.replaceAll('errors="0"', 'errors="1"'),
        clean.replaceAll('failures="0"', 'failures="1"'),
        clean.replace('name="first"/>', 'name="first"><failure/></testcase>')
    ])
        assert.throws(() => read(change), reason('JUNIT_INVALID'))
    const failed = clean
        .replace('name="first"/>', 'name="first"><failure/></testcase>')
        .replace('failures="0"', 'failures="1"')
        .replace('failures="0"', 'failures="1"')
    assert.throws(() => read(failed), reason('ACTON_ASSERTION'))
    const required = [{ id: 'public-register', test: 'second' }]
    assert.throws(() => junitCases(dir, required), reason('ACTON_ASSERTION'))
    writeFileSync(xml, failed.replace('second', 'other'))
    assert.throws(() => junitCases(dir, required), {
        code: 'JUNIT_CASE',
        exit: 5,
        details: { case: 'public-register', found: 0, failures: ['first'] }
    })
    writeFileSync(xml, failed.replace('first', 'second'))
    assert.throws(() => junitCases(dir, required), {
        code: 'JUNIT_CASE',
        exit: 5,
        details: { case: 'public-register', found: 2, failures: ['second'] }
    })
    writeFileSync(xml, failed.replace('second', 'other').replace('tests="2"', 'tests="3"'))
    assert.throws(() => junitCases(dir, required), reason('JUNIT_INVALID'))
    const mixed = failed.replace('name="second"/>', 'name="second"><skipped/></testcase>')
    assert.throws(() => read(mixed), { code: 'JUNIT_SKIPPED', exit: 5 })
    assert.deepEqual(read(clean), ['first', 'second'])
})

test('Validate locks, proof scopes, reports and bundle indices', () => {
    const ajv = new Ajv2020({ strictRequired: false, allowUnionTypes: true })
    const hash = 'a'.repeat(64),
        model = {
            key: hash,
            revision: 'b'.repeat(40),
            hash,
            flags: ['//:oracle'],
            resources: 'wall=1 rssKiB=1',
            graph: { actions: hash, threads: { oracle: 12 }, modules: ['model'] }
        }
    const report = {
        schema: 1,
        profile: m.profile,
        command: 'test',
        runId: 'test',
        status: 'completed',
        modelProof: 'proved',
        traceCheck: 'matched',
        tolkEquivalence: 'not-proved',
        coverage: {},
        stages: {},
        model
    }
    const bundle = {
        schema: 1,
        profile: m.profile,
        normalizer: 1,
        runId: 'test',
        revision: model.revision,
        interface: hash,
        driver: hash,
        replay: 'rattle-tolk replay',
        report: 'report.json',
        model,
        manifest: '0'.repeat(64),
        sources: hash,
        command: 'check',
        parameters: { fuzzSeed: 42, dev: false, node: process.version },
        inventory: [{ path: 'report.json', size: 10, sha256: hash }]
    }
    const sample: Record<string, unknown[]> = {
        report: [report],
        bundle: [bundle],
        lock: [],
        obligations: []
    }
    for (const dir of ['examples/pair', 'examples/single', 'tests/compat/toggle']) {
        sample.lock.push(json(dir + '/verification/toolchain.lock.json'))
        sample.obligations.push(json(dir + '/verification/obligations.json'))
    }
    for (const [name, items] of Object.entries(sample)) {
        const valid = ajv.compile(json('schemas/' + name + '.schema.json'))
        if (name === 'bundle') {
            const version = (node: string) => valid({ ...bundle, parameters: { ...bundle.parameters, node } })
            assert(version('v24.0.0-rc.1'))
            assert(!version('v24.0.0-'))
        }
        for (const item of items) {
            assert(valid(item), JSON.stringify(valid.errors))
            assert(!valid({ ...(item as object), schema: 2 }))
            assert(!valid({ ...(item as object), unknown: true }))
        }
    }
})

test('Import preserves existing model files and stops at the missing proof registry', () => {
    const cwd = join(temp, 'imported')
    cpSync('tests/compat/toggle', cwd, {
        recursive: true,
        filter: (f) =>
            !f.endsWith('verification') && !f.endsWith('.rattle-tolk') && !f.endsWith('rattle-tolk.json')
    })
    const invoke = (...args: string[]) =>
        spawnSync(join(process.cwd(), 'src/cli.ts'), [...args, '--json'], {
            cwd,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'pipe']
        })
    assert.equal(invoke('init', '.').status, 0)
    const file = join(cwd, 'verification/model/src/lib.rt')
    writeFileSync(file, '// Keep these handwritten rules\n')
    assert.equal(invoke('init', '.').status, 0)
    assert.equal(readFileSync(file, 'utf8'), '// Keep these handwritten rules\n')
    const incomplete = invoke('build')
    assert.equal(incomplete.status, 2)
    assert.match(JSON.parse(incomplete.stdout).error.path, /^\/cases\/0\/initial\//)
    cpSync('tests/compat/toggle/rattle-tolk.json', join(cwd, 'rattle-tolk.json'))
    const missing = invoke('check')
    assert.equal(missing.status, 3)
    assert.equal(JSON.parse(missing.stdout).error.code, 'MODEL_MISSING')
    assert.equal(invoke('generate').status, 0)
    assert.equal(invoke('generate', '--check').status, 0)
    assert.equal(invoke('check', '--dev').status, 2)
})

test('Reject unsupported raw Forward fields at the CLI boundary before running a model', async () => {
    const { Address, beginCell, Cell } = await import('@ton/core')
    const p = join(temp, 'raw input')
    cpSync(project, p, { recursive: true })
    const bad = beginCell()
        .storeUint(0x46574431, 32)
        .storeUint(1, 64)
        .storeUint(7, 32)
        .storeAddress(new Address(-1, Buffer.alloc(32)))
        .endCell()
    const file = join(p, 'rattle-tolk.json')
    const invoke = () =>
        spawnSync(join(process.cwd(), 'src/cli.ts'), ['build', '--json'], { cwd: p, encoding: 'utf8' })
    assert.equal(invoke().status, 0)
    for (const [body, path] of [
        [bad, '/body/dest'],
        [beginCell().storeRef(Cell.EMPTY).endCell(), '/body']
    ] as const) {
        const copy = structuredClone(m)
        copy.cases[1].roots[0] = { from: 'issuer', to: 'r', bodyBoc64: body.toBoc().toString('base64') }
        save(file, copy)
        const r = invoke(),
            out = JSON.parse(r.stdout)
        assert.equal(r.status, 2, r.stdout + r.stderr)
        assert.equal(out.error.code, 'UNSUPPORTED')
        assert.equal(out.error.path, path)
        assert.equal(out.modelProof, 'not-run')
        save(file, m)
        assert.equal(invoke().status, 0)
    }
})

test('Count only executed getter assertions inside the test body', () => {
    const source = [
        'get fun `test single`() {',
        '/*',
        'expect(c.current()).toEqual(900);',
        '*/',
        'val s = "expect(c.current()).toEqual(901);";',
        '// expect(c.current()).toEqual(902);',
        'if (false) {',
        '    expect(c.current()).toEqual(903);',
        '}',
        'expect(c.current()).toEqual(7);',
        '}',
        'fun unused() {',
        'expect(c.current()).toEqual(904);',
        '}'
    ].join('\n')
    const rows = assertions(
        source,
        'tests/flow.test.tolk',
        new Set([1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14])
    )
    assert.deepEqual(
        rows.map((a) => [a.test, a.expected]),
        [['test single', '7']]
    )
})
