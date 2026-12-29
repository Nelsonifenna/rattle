#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { build, replay, saveBundle, saveRun } from './lib/bundle.ts'
import { CheckFailure } from './lib/consumer.ts'
import { prove, verify } from './lib/proof.ts'
import { counterProbe } from './lib/counter.ts'
import { Failure } from './lib/data.ts'
import { checkInventory } from './lib/inventory.ts'
import { Divergence } from './lib/mixed.ts'
import { request } from './lib/profile.ts'
import { referenceTools, runReferences } from './lib/sources.ts'

const operations = {
    run: ['request'],
    prove: ['request', 'sources', 'fift-sha256', 'antt', 'core'],
    accept: ['profile', 'sources', 'fift-sha256', 'antt', 'core', 'check-only'],
    'verify-receipt': ['receipt', 'receipt-sha256', 'fift-sha256', 'antt', 'core'],
    verify: ['bundle', 'index-sha256', 'fift-sha256', 'antt', 'core'],
    inventory: ['check', 'sources', 'counter'],
    steps: ['antt', 'case', 'sources'],
    fragment: ['antt', 'boc', 'sources'],
    compare: ['request', 'references', 'sources', 'fift-sha256'],
    replay: ['bundle', 'index-sha256', 'fift-sha256']
}
function usage(): never {
    throw new Failure(
        2,
        'USAGE',
        'Expected accept --profile cp0-arith-v1, verify-receipt --receipt FILE --receipt-sha256 HEX, run or prove --request FILE, verify --bundle DIR --index-sha256 HEX, inventory --check, compare --request FILE --references lean,fift, replay --bundle DIR --index-sha256 HEX, steps --antt FILE [--case ID] [--sources DIR] or fragment --antt FILE [--boc HEX] [--sources DIR]'
    )
}
function argumentsForCommand() {
    try {
        return parseArgs({
            allowPositionals: true,
            tokens: true,
            options: {
                json: { type: 'boolean' },
                check: { type: 'boolean' },
                counter: { type: 'boolean' },
                sources: { type: 'string' },
                request: { type: 'string' },
                antt: { type: 'string' },
                core: { type: 'string' },
                receipt: { type: 'string' },
                profile: { type: 'string' },
                'receipt-sha256': { type: 'string' },
                'check-only': { type: 'boolean' },
                boc: { type: 'string' },
                case: { type: 'string' },
                references: { type: 'string' },
                bundle: { type: 'string' },
                'index-sha256': { type: 'string' },
                'fift-sha256': { type: 'string' }
            }
        })
    } catch {
        return usage()
    }
}

async function main() {
    if (process.versions.node.split('.')[0] !== '24')
        throw new Failure(5, 'NODE_VERSION', 'Expected Node.js 24')
    const { positionals, values, tokens } = argumentsForCommand()
    if (positionals.length !== 1 || !Object.hasOwn(operations, positionals[0])) return usage()
    const command = positionals[0] as keyof typeof operations
    const names = tokens.filter((t) => t.kind === 'option').map((t) => t.name)
    if (
        new Set(names).size !== names.length ||
        !names.every((n) => n === 'json' || operations[command].includes(n))
    )
        return usage()
    const fiftPin = values['fift-sha256']
    if (fiftPin !== undefined && !/^[0-9a-f]{64}$/.test(fiftPin)) return usage()
    if (command === 'inventory') {
        if (!values.check || values.sources === '') return usage()
        const inventory = checkInventory(values.sources === undefined ? undefined : resolve(values.sources))
        return { ...inventory, ...(values.counter ? { counter: await counterProbe() } : {}), status: 0 }
    }
    if (command === 'fragment') {
        if (!values.antt || values.sources === '' || values.boc === '') return usage()
        const { fragment } = await import('./lib/fragment.ts')
        return fragment(values.antt, values.boc, values.sources)
    }
    if (command === 'steps') {
        if (!values.antt || values.sources === '' || values.case === '') return usage()
        const { compareSteps } = await import('./lib/step-compare.ts')
        return compareSteps(values.antt, values.case, values.sources)
    }
    if (command === 'run') {
        if (!values.request) return usage()
        return saveRun(resolve('.rattle-tvm/runs'), readFileSync(values.request))
    }
    const checkers = {
        checker: values.antt ?? process.env.ANTT_BIN ?? 'antt/target/debug/antt',
        core: values.core ?? process.env.ANTT_CORE_BIN ?? 'antt/target/debug/antt-core'
    }
    if (values.antt === '' || values.core === '') return usage()
    if (command === 'accept' || command === 'verify-receipt') {
        const { accept, verifyReceipt } = await import('./lib/acceptance.ts')
        try {
            if (command === 'accept') {
                if (!values.profile || values.sources === '') return usage()
                if (values.profile !== 'cp0-arith-v1')
                    throw new Failure(2, 'UNSUPPORTED_PROFILE', 'Only cp0-arith-v1 has a qualification suite')
                return accept(
                    checkers,
                    values.sources ?? process.env.TVM_SOURCES,
                    fiftPin,
                    values['check-only']
                )
            }
            const pin = values['receipt-sha256']
            if (!values.receipt || !pin || !/^[a-f0-9]{64}$/.test(pin)) return usage()
            return verifyReceipt(resolve(values.receipt), pin, checkers, fiftPin)
        } catch (e) {
            if (e instanceof Failure && e.status === 2) throw e
            const status = e instanceof CheckFailure || e instanceof Failure ? e.status : 5
            return {
                status,
                acceptance: status === 3 || status === 4 ? 'rejected' : 'incomplete',
                code: e instanceof Failure ? e.code : status === 3 ? 'PROOF_REJECTED' : 'INCOMPLETE_EVIDENCE',
                message: String(e),
                ...(e instanceof Divergence
                    ? { input: e.input, prefix: e.prefix, firstDifference: e.firstDifference }
                    : {})
            }
        }
    }
    if (command === 'prove') {
        const sources = values.sources ?? process.env.TVM_SOURCES
        if (!values.request || sources === '' || (fiftPin && !sources)) return usage()
        return prove(resolve('.rattle-tvm/runs'), readFileSync(values.request), checkers, sources, fiftPin)
    }
    if (command === 'replay' || command === 'verify') {
        const pin = values['index-sha256']
        if (!values.bundle || !pin || !/^[a-f0-9]{64}$/.test(pin)) return usage()
        if (command === 'verify') return verify(resolve(values.bundle), pin, checkers, fiftPin)
        return replay(resolve(values.bundle), pin, fiftPin)
    }
    if (!values.request || values.references !== 'lean,fift') return usage()
    const { input, decoded } = request(readFileSync(values.request))
    const dir = values.sources ?? process.env.TVM_SOURCES
    if (!dir) throw new Failure(5, 'MISSING_SOURCES', 'Set TVM_SOURCES or use --sources DIR')
    checkInventory()
    const tools = referenceTools(resolve(dir), fiftPin)
    const capture = runReferences(tools, input)
    return { ...saveBundle(resolve('.rattle-tvm/runs'), input, capture, build(tools)), decoded }
}
try {
    const result = await main()
    process.exitCode = result.status
    console.log(JSON.stringify(result))
} catch (e) {
    const error =
        e instanceof Failure || e instanceof CheckFailure
            ? e
            : new Failure(5, 'INCOMPLETE_EVIDENCE', String(e))
    process.exitCode = error.status
    console.log(
        JSON.stringify({
            status: error.status,
            code:
                error instanceof CheckFailure
                    ? error.status === 3
                        ? 'PROOF_REJECTED'
                        : 'INCOMPLETE_EVIDENCE'
                    : error.code,
            message: error.message,
            proof:
                error instanceof CheckFailure
                    ? error.status === 3
                        ? 'rejected'
                        : 'inconclusive'
                    : 'not-run',
            coreRecheck:
                error instanceof CheckFailure && error.phase === 'core'
                    ? error.status === 3
                        ? 'rejected'
                        : 'inconclusive'
                    : 'not-run',
            comparison: 'incomplete'
        })
    )
}
