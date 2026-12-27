import { Cell, loadMessage, loadTransaction } from '@ton/core'
import { outgoingCells } from './snapshot-forward.ts'
import { ToolError } from './types.ts'

export type Receipt = {
    event: string
    transaction: Cell
    field: { path: string; before: string; after: string }
    role?: 'request' | 'notification' | 'return'
}

export function header(cell: Cell) {
    const message = loadMessage(cell.beginParse())
    const m = message.info
    if (
        m.type !== 'internal' ||
        !m.ihrDisabled ||
        message.init ||
        m.value.other ||
        m.src.workChain !== 0 ||
        m.dest.workChain !== 0
    )
        throw new ToolError(2, 'UNSUPPORTED', 'Expected a plain basechain message')
    return {
        hash: cell.hash().toString('hex'),
        src: m.src.toRawString(),
        dest: m.dest.toRawString(),
        createdLt: String(m.createdLt),
        bounce: m.bounce,
        bounced: m.bounced,
        body: message.body.hash().toString('hex'),
        value: String(m.value.coins)
    }
}
export function identify(receipt: Receipt) {
    const tx = loadTransaction(receipt.transaction.beginParse())
    return { event: receipt.event, lt: String(tx.lt), hash: receipt.transaction.hash().toString('hex') }
}

export function deliveryInput(record: Receipt) {
    const cell = record.transaction.refs[0].beginParse().loadMaybeRef()
    if (!cell) throw new ToolError(5, 'DELIVERY_EVIDENCE', 'Missing original input')
    const message = header(cell)
    const tx = loadTransaction(record.transaction.beginParse())
    if (tx.address !== BigInt('0x' + message.dest.slice(2)))
        throw new ToolError(5, 'DELIVERY_ADDRESS', message.dest)
    return message
}

export function linkDeliveries(records: Receipt[]) {
    const unique = new Map<string, Receipt>()
    for (const record of records) {
        const hash = identify(record).hash
        if (!unique.has(hash)) unique.set(hash, record)
    }
    const incoming = new Map<string, Receipt>()
    for (const record of unique.values()) {
        const { hash } = deliveryInput(record)
        if (incoming.has(hash)) throw new ToolError(5, 'DELIVERY_AMBIGUOUS', hash)
        incoming.set(hash, record)
    }
    return [...unique.values()].flatMap((sender) => {
        const sent = outgoingCells(sender.transaction)
        const tx = loadTransaction(sender.transaction.beginParse())
        return sent
            .keys()
            .sort((a, b) => a - b)
            .map((index) => {
                const message = header(sent.get(index)!)
                if (tx.address !== BigInt('0x' + message.src.slice(2)))
                    throw new ToolError(5, 'DELIVERY_ADDRESS', message.src)
                const recipient = incoming.get(message.hash)
                const d = recipient && loadTransaction(recipient.transaction.beginParse()).description
                if (d && d.type !== 'generic') throw new ToolError(2, 'UNSUPPORTED', d.type)
                return {
                    message,
                    index,
                    sender: identify(sender),
                    delivery: recipient ? 'confirmed' : 'unconfirmed',
                    recipient: recipient && identify(recipient),
                    compute:
                        d?.computePhase.type === 'vm'
                            ? { success: d.computePhase.success, exit: d.computePhase.exitCode }
                            : d?.computePhase,
                    aborted: d?.aborted,
                    field: recipient && {
                        ...recipient.field,
                        changed: recipient.field.after !== recipient.field.before
                    },
                    notification: recipient ? recipient.role === 'notification' : null,
                    returned: recipient ? message.bounced || recipient.role === 'return' : null
                }
            })
    })
}
