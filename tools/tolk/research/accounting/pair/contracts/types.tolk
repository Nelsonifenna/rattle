struct (0x53484654) Shift { q: uint64 slot: uint8 up: bool d: uint8 }
struct (0x42494e44) Bind { peer: address }
struct (0x52454344) Record { q: uint64 slot: uint8 oldP: uint8 oldN: uint8 newP: uint8 newN: uint8 }
struct (0x41434b31) Ack { q: uint64 }

struct DeskState {
    issuer: address
    peer: address
    bound: bool
    aP: uint8
    aN: uint8
    bP: uint8
    bN: uint8
    last: uint64
    busy: bool
    failed: bool
    slot: uint8
    oldP: uint8
    oldN: uint8
}

struct TotalsState { owner: address P: uint8 N: uint8 last: uint64 }
