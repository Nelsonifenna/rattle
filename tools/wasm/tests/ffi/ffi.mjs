export default (guest) => ({
    'app::swap': (first, second) => [second, first],
    'app::apply': (callback, value) => {
        const view = new DataView(guest.memory.buffer)
        if (callback < 0n || callback + 8n > BigInt(view.byteLength)) throw Error('Invalid callback pointer')
        const slot = view.getBigUint64(Number(callback), true)
        if (slot >= BigInt(guest.callbacks.length)) throw Error('Invalid callback index')
        const fn = guest.callbacks.get(Number(slot))
        if (typeof fn !== 'function') throw Error('Empty callback slot')
        return fn(value)
    }
})
