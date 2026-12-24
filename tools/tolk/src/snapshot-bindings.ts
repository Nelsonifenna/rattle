import { mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { canonical } from './abi.ts'
import { local } from './snapshot-input.ts'
import { buildModel } from './snapshot-rules.ts'
import { digest, sha } from './proof.ts'
import { ToolError } from './types.ts'
import type { Snapshot, SnapshotCase } from './snapshot-types.ts'
import { selectSnapshotVersion, type SnapshotVersion } from './snapshot-versions.ts'

type Program = { model: string; decoder: string; rule?: string; ruleCheck?: Snapshot['ruleCheck'] }
type Binding = ReturnType<typeof buildModel> & { decoder: string }
export type Provenance = {
    model?: Binding['model']
    decoder?: string
    ruleReceipt?: string
    bindings?: Record<string, Binding>
}
type Selection = { spec: SnapshotCase; key: string; program: Program; version?: SnapshotVersion }

export function selectCases(spec: Snapshot, report: Record<string, any>) {
    const selected: Selection[] = []
    const omitted: string[] = []
    if (spec.versions) report.versionSelection = Object.create(null)
    for (const c of spec.cases) {
        if (!spec.versions) {
            if (!spec.model || !spec.decoder)
                throw new ToolError(2, 'SNAPSHOT_PROFILE', 'Missing model or decoder')
            selected.push({
                spec: c,
                key: 'default',
                program: {
                    model: spec.model,
                    decoder: spec.decoder,
                    rule: spec.rule,
                    ruleCheck: spec.ruleCheck
                }
            })
            continue
        }
        const codeHash = c.account.code.hash
        const result = selectSnapshotVersion(spec.versions, {
            id: c.id,
            codeHash,
            clock: c.clock ?? spec.emulator.clock,
            configuration: { network: c.account.network }
        })
        if (result.status !== 'selected') {
            report.versionSelection[c.id] = result
            omitted.push(c.id)
            continue
        }
        const { version } = result
        selected.push({ spec: c, key: codeHash, program: version, version })
        report.versionSelection[c.id] = { codeHash, status: 'selected', layout: version.layout }
    }
    return { selected, omitted }
}

export function bindPrograms(
    selected: Selection[],
    project: string,
    root: string,
    cache: string,
    saved?: Provenance
) {
    const programs = new Map<string, { decoderBytes: Buffer; executable: string }>()
    const bindings: Record<string, Binding> = {}
    for (const { key, program } of selected) {
        if (programs.has(key)) continue
        const dir = key === 'default' ? cache : join(cache, key)
        if (!saved && dir !== cache) mkdirSync(dir, { mode: 0o700 })
        const executable = join(dir, 'oracle')
        const decoderBytes = readFileSync(local(root, program.decoder, saved ? 5 : 2))
        const decoder = sha(decoderBytes)
        if (saved) {
            const entry = key === 'default' ? saved : saved.bindings?.[key]
            if (!entry || entry.decoder !== decoder) throw new ToolError(5, 'SNAPSHOT_INTEGRITY', 'decoder')
            if (
                !entry.model ||
                realpathSync(executable) !== executable ||
                digest(executable) !== entry.model.executable
            )
                throw new ToolError(5, 'SNAPSHOT_INTEGRITY', 'executable')
        } else {
            bindings[key] = {
                decoder,
                ...buildModel(project, root, dir, program)
            }
        }
        programs.set(key, { decoderBytes, executable })
    }
    return { programs, provenance: bindings.default ?? { bindings } }
}

export function reportVersions(
    spec: Snapshot,
    entries: Selection[],
    configs: string[],
    report: Record<string, any>
) {
    if (!spec.versions) return
    for (const [i, { spec: c, key: codeHash }] of entries.entries()) {
        const clock = c.clock ?? spec.emulator.clock
        const configuration = { network: c.account.network, configSha256: configs[i] }
        const result = selectSnapshotVersion(spec.versions, { id: c.id, codeHash, clock, configuration })
        if (result.status !== 'selected') throw new ToolError(5, 'VERSION_BINDING', c.id)
        const { version, applicableRules } = result
        const excluded = version.rules
            .filter((r) => !applicableRules.includes(r))
            .map((rule) => ({
                rule,
                reason:
                    clock < (rule.interval.from ?? 0) || clock > (rule.interval.through ?? 4294967295)
                        ? 'outside interval'
                        : 'configuration differs'
            }))
        report.versionSelection[c.id] = {
            ...report.versionSelection[c.id],
            clock,
            configuration,
            applicableRules,
            excluded,
            assumptions: applicableRules.filter((r) => r.evidence === 'observed').map((r) => r.source)
        }
    }
}

export function crossVersion(selected: Selection[], report: Record<string, any>) {
    const pairs: { left: string; right: string; reasons: string[] }[] = []
    for (const [index, left] of selected.entries())
        for (const right of selected.slice(index + 1)) {
            if (left.key === right.key) continue
            const a = left.spec,
                b = right.spec
            const reasons: string[] = []
            if (left.version?.layout !== right.version?.layout) reasons.push('state layout differs')
            if (a.account.data.hash !== b.account.data.hash) reasons.push('initial data differs')
            if (a.account.balance !== b.account.balance) reasons.push('initial balance differs')
            if (a.account.address !== b.account.address) reasons.push('account address differs')
            const input = (c: SnapshotCase) => c.messages.map(({ body, ...m }) => ({ ...m, body: body.hash }))
            if (canonical(input(a)) !== canonical(input(b))) reasons.push('messages differ')
            const row = (id: string) => report.versionSelection[id]
            if (row(a.id).clock !== row(b.id).clock) reasons.push('clock differs')
            if (canonical(row(a.id).configuration) !== canonical(row(b.id).configuration))
                reasons.push('configuration differs')
            for (const c of [a, b]) {
                if (!report.coverage[c.id]) reasons.push(c.id + ' not selected for replay')
                if (row(c.id).excluded.length) reasons.push(c.id + ' rules out of scope')
            }
            pairs.push({ left: a.id, right: b.id, reasons })
        }
    const unchecked = Object.keys(report.versionSelection).filter(
        (id) => report.versionSelection[id].status !== 'selected'
    )
    return { compatible: pairs.filter((p) => !p.reasons.length).length, pairs, unchecked }
}
