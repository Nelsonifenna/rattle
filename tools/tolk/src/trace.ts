import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
    Address,
    beginCell,
    Cell,
    loadOutList,
    loadShardAccount,
    loadTransaction,
    storeMessage,
    type Message,
    type Transaction
} from '@ton/core'
import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { artifactJson, missingArtifact } from './artifact.ts'
import {
    isApplicationExit,
    ToolError,
    type Case,
    type Manifest,
    type Observation,
    type Send
} from './types.ts'

function fail(code: string, message: string): never {
    throw new ToolError(5, code, message)
}
function cell(s: string): Cell {
    try {
        return Cell.fromBase64(s)
    } catch {
        fail('TRACE_BOC', 'Invalid or missing BoC')
    }
}
const integer = (b: Buffer) => BigInt('0x' + b.toString('hex'))
const hash = (m: Message) => beginCell().store(storeMessage(m)).endCell().hash().toString('hex')

export function junitCases(dir: string, required: readonly Pick<Case, 'id' | 'test'>[] = []) {
    if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) missingArtifact('junit')
    const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', apos: "'", quot: '"' }
    function decode(name: string) {
        if (/&#(?!(?:[0-9]+|x[0-9a-fA-F]+);)/.test(name)) fail('JUNIT_INVALID', 'Invalid character reference')
        return name.replace(/&(amp|lt|gt|apos|quot|#[0-9]+|#x[0-9a-fA-F]+);/g, (_, key: string) => {
            if (key[0] !== '#') return entities[key]
            const point = key[1] === 'x' ? parseInt(key.slice(2), 16) : Number(key.slice(1))
            if (
                (point < 32 && ![9, 10, 13].includes(point)) ||
                (point >= 0xd800 && point <= 0xdfff) ||
                point === 0xfffe ||
                point === 0xffff ||
                point > 0x10ffff
            )
                fail('JUNIT_INVALID', 'Invalid character reference')
            return String.fromCodePoint(point)
        })
    }
    const parser = new XMLParser({
        ignoreAttributes: false,
        processEntities: false,
        isArray: (tag) => tag === 'testsuite' || tag === 'testcase',
        updateTag(tag, path) {
            // Only the flat suites emitted by Acton contribute to the totals
            if (typeof path !== 'string') fail('JUNIT_INVALID', tag)
            if (
                (tag === 'testsuites' && path !== 'testsuites') ||
                (tag === 'testsuite' && !['testsuite', 'testsuites.testsuite'].includes(path)) ||
                (tag === 'testcase' &&
                    !['testsuite.testcase', 'testsuites.testsuite.testcase'].includes(path))
            )
                fail('JUNIT_INVALID', 'Unexpected ' + path)
            return tag
        }
    })
    const names: string[] = []
    const failures: string[] = []
    const skipped: string[] = []
    const counts = () => ({ tests: 0, failures: 0, errors: 0, disabled: 0, skipped: 0 })
    function reconcile(node: Record<string, unknown>, actual: ReturnType<typeof counts>, file: string) {
        for (const [field, count] of Object.entries(actual)) {
            const value = node['@_' + field]
            if (
                value !== undefined &&
                (typeof value !== 'string' || !/^\d+$/.test(value) || Number(value) !== count)
            )
                fail('JUNIT_INVALID', file + ' has inconsistent ' + field)
        }
    }
    for (const f of readdirSync(dir).filter((f) => f.endsWith('.xml'))) {
        const xml = readFileSync(join(dir, f), 'utf8')
        if (xml.includes('<!DOCTYPE') || XMLValidator.validate(xml) !== true) fail('JUNIT_INVALID', f)
        const doc = parser.parse(xml)
        const total = counts()
        for (const s of doc.testsuites?.testsuite ?? doc.testsuite ?? []) {
            if (!s.testcase?.length || s['@_tests'] === undefined) fail('JUNIT_INVALID', f)
            const suite = counts()
            for (const t of s.testcase) {
                const title = t['@_name']
                if (typeof title !== 'string') fail('JUNIT_INVALID', f)
                const name = decode(title)
                if (('@_status' in t && t['@_status'] !== 'disabled') || '@_result' in t)
                    fail('JUNIT_INVALID', name)
                suite.tests++
                const disabled = 'disabled' in t || t['@_status'] === 'disabled'
                if (['failure', 'error', 'skipped'].filter((key) => key in t).length + Number(disabled) > 1)
                    fail('JUNIT_INVALID', name)
                if ('failure' in t) suite.failures++
                if ('error' in t) suite.errors++
                if ('skipped' in t) suite.skipped++
                if (disabled) suite.disabled++
                if ('failure' in t || 'error' in t) failures.push(name)
                if ('skipped' in t || disabled) skipped.push(name)
                names.push(name)
            }
            reconcile(s, suite, f)
            for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += suite[key]
        }
        if (doc.testsuites) reconcile(doc.testsuites, total, f)
        if (!total.tests) fail('JUNIT_CASE', 'No test cases in ' + f)
    }
    const countsByName = new Map<string, number>()
    for (const name of names) countsByName.set(name, (countsByName.get(name) ?? 0) + 1)
    for (const { id, test } of required) {
        const found = countsByName.get(test) ?? 0
        if (found !== 1)
            throw new ToolError(5, 'JUNIT_CASE', 'Expected one JUnit result for ' + test, {
                case: id,
                found,
                failures
            })
    }
    if (!names.length) fail('JUNIT_CASE', 'No test cases in build/junit')
    if (skipped.length) fail('JUNIT_SKIPPED', skipped.join(', '))
    if (failures.length) throw new ToolError(1, 'ACTON_ASSERTION', failures.join(', '))
    return names
}

export function actions(raw: Transaction, encoded: string | null): Send[] {
    const d = raw.description
    if (d.type !== 'generic' || d.destroyed || raw.endStatus !== 'active')
        fail('TRACE_STATUS', 'Expected an active contract')
    if (d.computePhase.type !== 'vm') fail('COMPUTE_SKIPPED', d.computePhase.reason)
    if (d.bouncePhase && d.bouncePhase.type !== 'ok') fail('BOUNCE_FAILED', d.bouncePhase.type)
    if (!d.computePhase.success) {
        if (!d.aborted || d.actionPhase || encoded || !isApplicationExit(d.computePhase.exitCode))
            fail('COMPUTE_FAILED', String(d.computePhase.exitCode))
        if (
            raw.inMessage?.info.type !== 'internal' ||
            raw.inMessage.info.bounce !== !!d.bouncePhase ||
            raw.outMessagesCount !== Number(!!d.bouncePhase)
        )
            fail('BOUNCE_MISSING', 'Invalid rejection delivery')
        return []
    }
    const a = d.actionPhase
    if (d.aborted || !a?.success || !a.valid || a.resultCode || a.skippedActions || d.bouncePhase)
        fail('ACTION_FAILED', String(a?.resultCode))
    if (encoded === null) fail('ACTION_MISSING', 'No OutList')
    const list = cell(encoded)
    if (integer(list.hash()) !== a.actionListHash) fail('ACTION_HASH', 'Invalid OutList hash')
    const sends = loadOutList(list.beginParse())
    if (sends.length !== a.totalActions || sends.length !== raw.outMessagesCount)
        fail('ACTION_COUNT', 'Incomplete actions')
    return sends.map((s) => {
        if (
            s.type !== 'sendMsg' ||
            s.outMsg.info.type !== 'internal' ||
            s.outMsg.init ||
            s.outMsg.info.value.other
        )
            fail('ACTION_UNSUPPORTED', s.type)
        const { dest, bounce, value } = s.outMsg.info
        return { dest, bounce, value: value.coins, body: s.outMsg.body, mode: s.mode }
    })
}

function decode(
    t: any,
    traceIndex: number,
    treasuryDeploy: boolean,
    wallets: Record<string, string>
): Observation {
    const tx = cell(t.raw_transaction),
        raw = loadTransaction(tx.beginParse())
    const before = cell(t.shard_account_before),
        after = cell(t.shard_account)
    const pre = loadShardAccount(before.beginParse()).account,
        post = loadShardAccount(after.beginParse())
    const account = post.account,
        info = raw.inMessage?.info
    if (
        !before.refs[0]?.hash().equals(raw.stateUpdate.oldHash) ||
        !after.refs[0]?.hash().equals(raw.stateUpdate.newHash)
    )
        fail('TRACE_HASH', 'Account hash mismatch at ' + t.lt)
    if (
        t.lt !== raw.lt.toString() ||
        post.lastTransactionLt !== raw.lt ||
        post.lastTransactionHash !== integer(tx.hash())
    )
        fail('TRACE_LT', 'Transaction identity mismatch at ' + t.lt)
    if (
        !account ||
        info?.type !== 'internal' ||
        !account.addr.equals(info.dest) ||
        raw.address !== integer(account.addr.hash) ||
        (pre && !pre.addr.equals(account.addr))
    )
        fail('TRACE_ADDRESS', t.lt)
    if (
        info.src.workChain ||
        info.dest.workChain ||
        info.value.other ||
        raw.inMessage!.body.refs.length ||
        raw.inMessage!.body.isExotic
    )
        throw new ToolError(2, 'UNSUPPORTED', 'Unsupported message at ' + t.lt, {
            path: '/traces/' + traceIndex + '/body'
        })
    const old = pre?.storage.state,
        current = account.storage.state
    if (
        current.type !== 'active' ||
        !current.state.code ||
        !current.state.data ||
        current.state.libraries?.size ||
        (old && (old.type !== 'active' || !old.state.code?.equals(current.state.code) || !old.state.data))
    )
        fail('TRACE_ACCOUNT', t.lt)
    const data = old?.type === 'active' ? old.state.data! : null
    const wallet = Object.entries(wallets).find(([address]) =>
        Address.parse(address).equals(account.addr)
    )?.[1]
    const treasury = wallet !== undefined
    if (treasuryDeploy !== (treasury && !!raw.inMessage?.init)) fail('TRACE_TREASURY', t.lt)
    if (!treasury && (current.state.data.refs.length || current.state.data.isExotic))
        throw new ToolError(2, 'UNSUPPORTED', 'Expected flat storage')
    if (
        !Array.isArray(t.child_transactions) ||
        (t.parent_transaction !== null && typeof t.parent_transaction !== 'string')
    )
        fail('TRACE_GRAPH', t.lt)
    return {
        traceIndex,
        lt: t.lt,
        parent: t.parent_transaction,
        children: t.child_transactions,
        raw,
        pre: data,
        post: current.state.data,
        code: current.state.code,
        actions: actions(raw, t.actions),
        treasury,
        wallet
    }
}

function tree(records: Observation[]) {
    const seen = new Map<string, number>()
    for (const o of records) {
        if (seen.has(o.lt)) fail('TRACE_DUPLICATE_LT', o.lt)
        if (o.parent === null && seen.size) fail('TRACE_ROOT', o.lt)
        if (o.parent !== null && !seen.has(o.parent)) fail('TRACE_PARENT', o.lt)
        const depth = o.parent === null ? 0 : seen.get(o.parent)! + 1
        if (depth > 64) fail('RESOURCE_LIMIT', 'Trace depth exceeded at ' + o.lt)
        seen.set(o.lt, depth)
        const children = records.filter((x) => x.parent === o.lt)
        if (
            children.length !== o.children.length ||
            children.length !== o.raw.outMessagesCount ||
            new Set(o.children).size !== children.length ||
            children.some((c) => !o.children.includes(c.lt))
        )
            fail('TRACE_GRAPH', o.lt)
        const msgs = new Set(children.map((c) => hash(c.raw.inMessage!)))
        for (const m of o.raw.outMessages.values()) if (!msgs.delete(hash(m))) fail('TRACE_DELIVERY', o.lt)
        if (msgs.size) fail('TRACE_DELIVERY', o.lt)
    }
}

export function readCase(build: string, item: Case, manifest: Manifest): Observation[] {
    junitCases(join(build, 'junit'), [item])
    return readTrace(build, item, manifest)
}

export function readTrace(build: string, item: Case, manifest: Manifest): Observation[] {
    try {
        const dir = join(build, 'traces')
        const cases = readdirSync(dir)
            .filter((f) => f.endsWith('_trace.json'))
            .map((f) => {
                const file = join(dir, f)
                if (statSync(file).size > manifest.limits.traceBytesPerCase) fail('RESOURCE_LIMIT', f)
                return artifactJson(build, 'traces/' + f)
            })
            .filter((d) => d.name === item.test)
        if (cases.length !== 1) fail('TRACE_CASE', item.test)
        const [d] = cases
        if (!d.traces.length || d.failed_messages?.length || d.skipped_traces_count)
            fail('TRACE_INCOMPLETE', item.test)
        const result: Observation[] = []
        const last = new Map<bigint, Buffer>()
        for (const [i, b] of d.traces.entries()) {
            if (!b.transactions.length || b.failed_messages?.length || b.skipped_traces_count)
                fail('TRACE_INCOMPLETE', item.test)
            if (result.length + b.transactions.length > manifest.limits.transactionsPerCase)
                fail('RESOURCE_LIMIT', 'Transaction limit at trace ' + i)
            const rows: Observation[] = b.transactions.map((t: any) =>
                decode(t, i, !!b.is_treasury_deploy, d.wallets)
            )
            rows.sort((a, b) => (a.raw.lt < b.raw.lt ? -1 : 1))
            tree(rows)
            for (const o of rows) {
                const prev = last.get(o.raw.address)
                if (prev && !prev.equals(o.raw.stateUpdate.oldHash)) fail('TRACE_CONTINUITY', o.lt)
                last.set(o.raw.address, o.raw.stateUpdate.newHash)
                result.push(o)
            }
        }
        const roots = result.filter((o) => o.parent === null && !o.raw.inMessage?.init)
        const deployments = result.filter((o) => !o.treasury && o.raw.inMessage?.init)
        if (roots.length !== item.roots.length || deployments.length !== item.deploy.length)
            fail('TRACE_INCOMPLETE', item.test)
        return result
    } catch (e) {
        if (e instanceof ToolError) throw e
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') missingArtifact('traces')
        fail('TRACE_INVALID', 'Invalid trace for ' + item.test)
    }
}
