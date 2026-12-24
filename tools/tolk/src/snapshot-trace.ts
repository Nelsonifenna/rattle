import { Address, Cell, loadShardAccount, loadTransaction, loadOutList, type Transaction } from '@ton/core'
import { ToolError } from './types.ts'
import { initialShard } from './snapshot-acton.ts'
import type { BoundarySend, BoundaryStep, Emulator, LoadedCase, RawStep } from './snapshot-types.ts'

const integer = (b: Buffer) => BigInt('0x' + b.toString('hex'))
function invalid(field: string): never {
    throw new ToolError(5, 'SNAPSHOT_EVIDENCE', field)
}
function unsupported(field: string): never {
    throw new ToolError(2, 'UNSUPPORTED', field)
}

function outgoing(tx: Transaction, encoded: string | null, pool: Address) {
    const d = tx.description
    if (d.type !== 'generic') unsupported('Transaction type ' + d.type)
    if (d.computePhase.type !== 'vm') unsupported('Skipped compute phase ' + d.computePhase.reason)
    if (!d.computePhase.success) unsupported('Compute exit ' + d.computePhase.exitCode)
    const phase = d.actionPhase
    if (!phase) invalid('actionPhase')
    if (!phase.success || !phase.valid || phase.skippedActions || phase.resultCode)
        unsupported('Action result ' + phase.resultCode + ', skipped actions ' + phase.skippedActions)
    if (d.destroyed || d.aborted || d.bouncePhase) unsupported('Destroyed, aborted or bounced transaction')
    if (!encoded) invalid('Missing action list')
    const list = Cell.fromBase64(encoded)
    if (integer(list.hash()) !== phase.actionListHash) invalid('actionListHash')
    const actions = loadOutList(list.beginParse())
    if (
        actions.length !== phase.totalActions ||
        tx.outMessages.size !== tx.outMessagesCount ||
        phase.messagesCreated !== tx.outMessagesCount
    )
        invalid('action count')
    const sends: BoundarySend[] = []
    for (const [index, action] of actions.entries()) {
        if (action.type === 'reserve') {
            if (action.mode !== 0 || action.currency.other) unsupported('reserve mode or extra currency')
            continue
        }
        if (action.type !== 'sendMsg') unsupported('action ' + action.type)
        if (![0, 1, 128].includes(action.mode))
            unsupported(`action ${index + 1} sendMsg mode ${action.mode}, expected 0, 1 or 128`)
        const sent = action.outMsg,
            nominal = sent.info
        if (nominal.type !== 'internal' || sent.init || nominal.value.other || nominal.dest.workChain !== 0)
            unsupported('outgoing message')
        const message = tx.outMessages.get(sends.length)
        const actual = message?.info
        if (
            !message ||
            actual?.type !== 'internal' ||
            message.init ||
            actual.value.other ||
            !actual.src.equals(pool) ||
            (nominal.src && !nominal.src.equals(pool)) ||
            !actual.dest.equals(nominal.dest) ||
            actual.bounce !== nominal.bounce ||
            actual.bounced ||
            nominal.bounced ||
            !message.body.equals(sent.body)
        )
            invalid(`action ${index + 1} outMessages/${sends.length}`)
        if (action.mode === 1 && actual.value.coins !== nominal.value.coins)
            invalid(`action ${index + 1} sendMsg mode 1 outMessages/${sends.length}/value`)
        sends.push({
            destination: actual.dest.toRawString(),
            bounce: actual.bounce,
            mode: action.mode,
            nominal: String(nominal.value.coins),
            actual: String(actual.value.coins),
            body: message.body
        })
    }
    if (sends.length !== tx.outMessagesCount || actions.length - sends.length !== phase.specActions)
        invalid('unmatched action')
    return {
        exit: d.computePhase.exitCode,
        sends,
        actions: actions.map((a) => ({ type: a.type, mode: 'mode' in a ? a.mode : undefined }))
    }
}

export function validateSteps(c: LoadedCase, steps: RawStep[], emulator: Emulator): BoundaryStep[] {
    const clock = c.spec.clock ?? emulator.clock
    const pool = Address.parse(c.spec.account.address)
    let previous = initialShard(c, clock)
    if (steps.length !== c.spec.messages.length) invalid(c.spec.id + ' message count')
    return steps.map((step, i) => {
        try {
            const before = Cell.fromBase64(step.shard_account_before),
                after = Cell.fromBase64(step.shard_account)
            const cell = Cell.fromBase64(step.raw_transaction),
                tx = loadTransaction(cell.beginParse())
            const pre = loadShardAccount(before.beginParse()),
                post = loadShardAccount(after.beginParse())
            if (!before.equals(previous)) invalid('shard_account_before')
            if (
                !before.refs[0]?.hash().equals(tx.stateUpdate.oldHash) ||
                !after.refs[0]?.hash().equals(tx.stateUpdate.newHash)
            )
                invalid('stateUpdate')
            if (
                tx.now !== clock ||
                step.lt !== String(tx.lt) ||
                tx.lt <= pre.lastTransactionLt ||
                tx.prevTransactionLt !== pre.lastTransactionLt ||
                tx.prevTransactionHash !== pre.lastTransactionHash ||
                post.lastTransactionLt !== tx.lt ||
                post.lastTransactionHash !== integer(cell.hash())
            )
                invalid('transaction identity')
            if (tx.address !== integer(pool.hash) || tx.oldStatus !== 'active' || tx.endStatus !== 'active')
                invalid('account')
            const input = c.spec.messages[i],
                m = tx.inMessage,
                info = m?.info
            if (
                !m ||
                m.init ||
                info?.type !== 'internal' ||
                info.bounced ||
                !info.ihrDisabled ||
                info.bounce !== input.bounce ||
                !info.src.equals(Address.parse(input.sender)) ||
                !info.dest.equals(pool) ||
                !info.dest.equals(Address.parse(input.destination)) ||
                info.value.other ||
                info.value.coins !== BigInt(input.value) ||
                !m.body.equals(c.bodies[i])
            )
                invalid('inMessage')
            function data(shard: typeof pre) {
                const a = shard.account,
                    state = a?.storage.state
                if (
                    !a?.addr.equals(pool) ||
                    a.storage.balance.other ||
                    state?.type !== 'active' ||
                    !state.state.code?.equals(c.code) ||
                    !state.state.data ||
                    state.state.libraries?.size
                )
                    invalid('active account code or data')
                return state.state.data
            }
            previous = after
            return {
                pre: data(pre),
                post: data(post),
                lt: step.lt,
                hash: cell.hash().toString('hex'),
                ...outgoing(tx, step.actions, pool)
            }
        } catch (e) {
            const err = e instanceof ToolError ? e : new ToolError(5, 'SNAPSHOT_EVIDENCE', String(e))
            throw new ToolError(err.exit, err.code, c.spec.id + ' step ' + (i + 1) + ' ' + err.message, {
                case: c.spec.id,
                step: i + 1
            })
        }
    })
}
