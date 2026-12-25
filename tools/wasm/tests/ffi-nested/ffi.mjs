export default function bind(guest) {
    function word(pointer) {
        const { buffer } = guest.memory
        if (pointer < 0n || pointer + 8n > BigInt(buffer.byteLength)) throw Error('Invalid data pointer')
        return new DataView(buffer, Number(pointer), 8)
    }
    return {
        'app::apply': (callback, pointer) => {
            const slot = word(callback).getBigUint64(0, true)
            if (!slot || slot >= BigInt(guest.callbacks.length)) throw Error('Invalid callback index')
            const fn = guest.callbacks.get(Number(slot))
            if (typeof fn !== 'function') throw Error('Empty callback slot')
            return fn(pointer)
        },
        'app::increment': (pointer) => {
            const view = word(pointer)
            const next = BigInt.asUintN(64, view.getBigUint64(0, true) + 1n)
            view.setBigUint64(0, next, true)
            return next
        }
    }
}
