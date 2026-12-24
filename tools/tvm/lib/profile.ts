import { Ajv2020 } from 'ajv/dist/2020.js'
import { join } from 'node:path'
import { Failure, model, parse, read } from './data.ts'

export type Value = { int: string } | { null: true }
export type StackItem = Value | { nan: true }
export type Request = {
    schema: 'tvm.request.v1'
    case: string
    profile: 'cp0-arith-v1'
    globalVersion: 19
    codeBocHex: string
    stack: Value[]
    gasLimit: string
    fuel: number
    environment: 'oracle60-v1'
}

export type Instruction = { id: string; offset: number; width: number; operand?: number }
export const profile = read<{
    id: string
    environment: string
    codepage: number
    globalVersion: number
    maxCodeBytes: number
    maxInitialStack: number
    defaultFuel: number
    instructions: Record<string, string>
    acceptance: string
}>(join(model, 'profiles/cp0-arith-v1.json'))
const ajv = new Ajv2020()
const checkRequest = ajv.compile<Request>(read<object>(join(model, 'schemas/request.schema.json')))
export const fits = (n: bigint) => -(1n << 256n) <= n && n < 1n << 256n
const invalid = (message: string): never => {
    throw new Failure(2, 'INVALID_REQUEST', message)
}
const unsupported = (message: string): never => {
    throw new Failure(2, 'UNSUPPORTED_PROFILE', message)
}

export function decode(codeBocHex: string, page = 0): Instruction[] {
    if (page !== 0) unsupported('Code page ' + page)
    const bytes = Buffer.from(codeBocHex, 'hex')
    if (bytes.length < 13 || bytes.toString('hex') !== codeBocHex || bytes.readUInt32BE() !== 0xb5ee9c72)
        invalid('Invalid code BoC')
    if (bytes[4] !== 1 || bytes[5] !== 1 || bytes[6] !== 1 || bytes[7] !== 1 || bytes[8] !== 0)
        unsupported('Expected one unindexed cell and one root without CRC')
    const code = bytes.subarray(13)
    if (bytes[9] !== code.length + 2 || bytes[10] !== 0) invalid('Invalid length or root index')
    if (bytes[11] !== 0 || bytes[12] % 2 !== 0)
        unsupported('Expected an ordinary byte-aligned cell without refs')
    if (bytes[12] !== 2 * code.length || code.length > 127) invalid('Invalid cell length')
    const result: Instruction[] = []
    for (let offset = 0; offset < code.length;) {
        const first = code[offset]
        const start = offset * 8
        if (first >> 4 === 7) {
            result.push({ id: 'PUSHINT_4', offset: start, width: 8, operand: ((first + 5) & 15) - 5 })
            offset++
        } else if (first === 0x80 && offset + 1 < code.length) {
            result.push({ id: 'PUSHINT_8', offset: start, width: 16, operand: code.readInt8(offset + 1) })
            offset += 2
        } else {
            const match = Object.entries(profile.instructions).find(
                ([, hex]) =>
                    /^[0-9a-f]+$/.test(hex) &&
                    code.subarray(offset, offset + hex.length / 2).toString('hex') === hex
            )
            if (!match) return unsupported('Unknown or truncated opcode at bit ' + start)
            const [id, hex] = match
            result.push({ id, offset: start, width: hex.length * 4 })
            offset += hex.length / 2
        }
    }
    return result
}

export function request(bytes: Buffer | string) {
    let v: unknown
    try {
        v = parse(bytes)
    } catch {
        return invalid('Expected unique keys, canonical numbers and UTF-8 JSON')
    }
    if (v && typeof v === 'object' && 'profile' in v && v.profile !== profile.id)
        return unsupported('Unknown execution profile')
    if (!checkRequest(v)) return invalid(ajv.errorsText(checkRequest.errors))
    if (BigInt(v.gasLimit) >= 1n << 63n) invalid('Gas exceeds the signed 64-bit limit')
    for (const [i, item] of v.stack.entries())
        if ('int' in item && !fits(BigInt(item.int))) invalid('Integer out of range at /stack/' + i)
    return { input: v, decoded: decode(v.codeBocHex) }
}
