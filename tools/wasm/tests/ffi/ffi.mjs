export default (guest) => ({
    'app::swap': (first, second) => [second, first],
    'app::apply': (callback, value) => {
        const view = new DataView(guest.memory.buffer)
        const slot = view.getBigUint64(Number(callback), true)
        return guest.callbacks.get(Number(slot))(value)
    }
})
