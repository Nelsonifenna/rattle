import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { Failure } from './data.ts'
import { CheckFailure, type consumer } from './consumer.ts'

function usage(): never {
    throw new Failure(
        2,
        'USAGE',
        'Use check --request FILE --antt FILE --core FILE --witness NEW or replay --request FILE --witness FILE --witness-sha256 HEX'
    )
}

export function proofCli({ scope, obligation, check, replay }: ReturnType<typeof consumer>) {
    function main() {
        if (process.versions.node.split('.')[0] !== '24')
            throw new Failure(5, 'NODE_VERSION', 'Expected Node.js 24')
        const { positionals, values, tokens } = (() => {
            try {
                return parseArgs({
                    allowPositionals: true,
                    tokens: true,
                    options: {
                        request: { type: 'string' },
                        witness: { type: 'string' },
                        antt: { type: 'string' },
                        core: { type: 'string' },
                        'witness-sha256': { type: 'string' },
                        json: { type: 'boolean' }
                    }
                })
            } catch {
                return usage()
            }
        })()
        const flags = tokens.filter((t) => t.kind === 'option').map((t) => t.name)
        const pin = values['witness-sha256']
        if (
            positionals.length !== 1 ||
            new Set(flags).size !== flags.length ||
            !values.request ||
            !values.witness
        )
            return usage()
        if (positionals[0] === 'check' && values.antt && values.core && pin === undefined)
            return check(readFileSync(values.request), values.antt, values.core, values.witness)
        if (
            positionals[0] === 'replay' &&
            pin &&
            /^[a-f0-9]{64}$/.test(pin) &&
            values.antt === undefined &&
            values.core === undefined
        )
            return replay(readFileSync(values.request), readFileSync(values.witness), pin)
        return usage()
    }

    try {
        console.log(JSON.stringify({ scope, ...main() }))
    } catch (e) {
        const status = e instanceof CheckFailure || e instanceof Failure ? e.status : 5
        const phase = e instanceof CheckFailure ? e.phase : undefined
        const verdict = status === 3 ? 'rejected' : 'inconclusive'
        process.exitCode = status
        console.log(
            JSON.stringify({
                scope,
                status,
                code:
                    status === 3
                        ? obligation + '_REJECTED'
                        : e instanceof Failure
                          ? e.code
                          : 'INCOMPLETE_EVIDENCE',
                proof: phase === 'consumer' ? verdict : phase === 'core' ? 'inconclusive' : 'not-run',
                coreRecheck: phase === 'core' ? verdict : 'not-run',
                message: String(e)
            })
        )
    }
}
