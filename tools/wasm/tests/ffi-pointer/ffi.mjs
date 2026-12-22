export default (guest) => ({
    'app::probe': (pointer) => {
        const view = new DataView(guest.memory.buffer)
        if (pointer < 0n || pointer + 8n > BigInt(view.byteLength)) throw Error('Invalid data pointer')
        return view.getBigUint64(Number(pointer), true)
    }
})
