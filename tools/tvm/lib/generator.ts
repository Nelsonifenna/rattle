import type { Request, Value } from './profile.ts'

const seed = 0xc0de0013

// Keep the generator independent of the decoder, interpreter and runners.
// Shuffle each int8 encoding into exactly one case. Exercise every tiny
// encoding with all sixteen tails, including valid code past early exits.
export function generate() {
    let state = seed
    function random() {
        state = (Math.imul(1664525, state) + 1013904223) >>> 0
        return state
    }
    const signed = Array.from({ length: 256 }, (_, i) => i)
    for (let i = 255; i > 0; i--) {
        const j = random() % (i + 1)
        const tmp = signed[i]
        signed[i] = signed[j]
        signed[j] = tmp
    }
    const programs = signed.map((x, i): Request => {
        const tiny = 0x70 + (i >> 4)
        const divisor = random() >>> 24 || 1
        const int = (n: number): Value => ({ int: String(n) })
        const prefix = [int((random() >>> 16) - 32768), int(-1), int(0), int(1)]
        function program(tail: number[], stack: Value[] = [], gas = 1000000): Request {
            const code = [0x80, x, tiny, ...tail]
            const wire = Buffer.from([code.length + 2, 0, 0, code.length * 2, ...code])
            return {
                schema: 'tvm.request.v1',
                case: 'm' + String(i).padStart(3, '0'),
                profile: 'cp0-arith-v1',
                globalVersion: 19,
                codeBocHex: 'b5ee9c720101010100' + wire.toString('hex'),
                stack,
                gasLimit: String(gas),
                fuel: 512,
                environment: 'oracle60-v1'
            }
        }
        switch (i % 16) {
            case 0:
                return program([0xa0], prefix)
            case 1:
                return program([0x01, 0xa1, 0xa3], prefix)
            case 2:
                return program([0x20, 0xa8, 0xa0])
            case 3:
                return program([0xa8, 0xa3])
            case 4:
                return program([0x80, divisor, 0xa9, 0x84])
            case 5:
                return program([0x80, divisor, 0xa9, 0x86])
            case 6:
                return program([0x83, 0xff, 0xb7, 0xa0, 0xb7, 0xa0])
            case 7:
                // SUB on duplicated NaN fails before the trailing ADD.
                return program([0xa3, 0x83, 0xff, 0x20, 0xa1, 0xa0])
            case 8:
                return program([0xb7, 0xa0, 0xa0])
            case 9:
                return program([0x01, 0xa8, 0xb7, 0xa0], [{ null: true }])
            case 10:
                return program([0x70, 0xa9, 0x84])
            // 26 + 18 + 18 for the code and 5 for implicit RET.
            case 11:
                return program([0xa0], [], 67)
            case 12:
                return program([0xa0], [], 66)
            case 13:
                return program([0xa9, 0x86, 0x01, 0x20])
            case 14:
                return program([0xa1, 0xa0], prefix)
            default:
                return program([0x20, 0x01], [], 43)
        }
    })
    return { schema: 'tvm.mixed.v1', generator: 'cp0-mixed-v1', seed, programs }
}

export function manifestBytes() {
    const { programs, ...header } = generate()
    const rows = programs.map((program) => '    ' + JSON.stringify(program))
    return Buffer.from(
        JSON.stringify(header, null, 2).slice(0, -2) +
            ',\n  "programs": [\n' +
            rows.join(',\n') +
            '\n  ]\n}\n'
    )
}
