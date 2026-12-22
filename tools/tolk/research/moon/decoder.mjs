// Decode GRAM swaps and the pool fields used by the model
function u64(n) {
    if (n < 0n || n >= 1n << 64n) throw Error('outside uint64')
    return String(n)
}
export function state(cell) {
    const s = cell.beginParse()
    s.loadAddress()
    if (s.loadMaybeAddress()) throw Error('expected native input')
    const wallet = s.loadAddress().toRawString()
    const lp = s.loadUint(8),
        fee = s.loadUint(8),
        supply = s.loadCoins()
    const r = s.loadRef().beginParse()
    const x = r.loadCoins(),
        y = r.loadCoins(),
        growth = r.loadUintBig(256)
    const growthY = r.loadUintBig(256),
        protocol = r.loadCoins(),
        protocolY = r.loadCoins()
    r.endParse()
    return {
        '/moon/x': u64(x),
        '/moon/y': u64(y),
        '/moon/protocol': u64(protocol),
        '/moon/supply': u64(supply),
        '/moon/lpBps': String(lp),
        '/moon/protocolBps': String(fee),
        '/moon/growth': String(growth),
        '/moon/growthY': String(growthY),
        '/moon/protocolY': u64(protocolY),
        '/moon/wallet': wallet
    }
}
export function request(body) {
    const s = body.beginParse()
    if (s.loadUint(32) !== 0xfa45056b) throw Error('expected swap')
    const query = u64(s.loadUintBig(64)),
        amount = u64(s.loadCoins())
    const recipient = s.loadAddress().toRawString(),
        minimum = u64(s.loadCoins())
    if (s.loadUint(2)) throw Error('unexpected continuation')
    s.endParse()
    return { query, amount, recipient, minimum }
}
export function args(state, request) {
    return [
        ...['x', 'y', 'protocol', 'supply', 'lpBps', 'protocolBps'].map((k) => state['/moon/' + k]),
        request.amount,
        request.minimum
    ]
}
export function predict(stdout, state, request) {
    if (!/^\d+( \d+){5}$/.test(stdout)) throw Error('invalid model reply')
    const [x, y, protocol, paid, hi, lo] = stdout.split(' ').map((n) => u64(BigInt(n)))
    const growth = BigInt(state['/moon/growth']) + (BigInt(hi) << 64n) + BigInt(lo)
    const transfer = paid !== '0'
    const { query, recipient } = request
    return {
        exit: 0,
        state: {
            ...state,
            '/moon/x': x,
            '/moon/y': y,
            '/moon/protocol': protocol,
            '/moon/growth': String(growth)
        },
        sends: [
            {
                query,
                operation: transfer ? '0x0f8a7ea5' : '0xff32da99',
                mode: transfer ? '0' : '128',
                destination: transfer ? state['/moon/wallet'] : recipient,
                recipient: transfer ? recipient : '',
                amount: transfer ? paid : request.amount
            }
        ]
    }
}
export function send({ body, destination, mode }) {
    const s = body.beginParse()
    const operation = '0x' + s.loadUint(32).toString(16).padStart(8, '0')
    const query = u64(s.loadUintBig(64)),
        amount = u64(s.loadCoins())
    const recipient = operation === '0x0f8a7ea5' ? s.loadAddress().toRawString() : ''
    return { query, operation, mode: String(mode), destination, recipient, amount }
}
