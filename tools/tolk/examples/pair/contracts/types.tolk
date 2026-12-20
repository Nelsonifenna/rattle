struct (0x41444431) Add { q: uint64 delta: uint32 }
struct (0x46574431) Forward { q: uint64 delta: uint32 dest: address }
struct CountState { owner: address last: uint64 n: uint32 }
struct RelayState {
    owner: address
    issued: uint64
    lastDest: address
    lastDelta: uint32
    failed: bool
}
