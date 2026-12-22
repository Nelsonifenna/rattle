import "@stdlib/tvm-dicts"
import "@acton/emulation/network"
import "@acton/emulation/testing"
import "@acton/types/transaction"

fun mount(addr: address, code: cell, data: cell) {
    var shard = testing.getShardAccount(addr)!;
    var account = shard.account.load();
    assert (account is TlbAccountInfo) throw 900;
    account.storage.state = TlbAccountStateActive {
        stateInit: {
            code,
            data,
            fixedPrefixLength: null,
            special: null,
            library: null,
        },
    };
    shard.account = (account as TlbAccount).toCell();
    testing.setShardAccount(addr, shard);
}

fun position(master: address, owner: address, principal: int): cell {
    var positions = createEmptyDict();
    positions.uDictSetBuilder(256, 42, beginCell().storeInt(principal, 64));
    return beginCell()
        .storeCoins(8)
        .storeAddress(master)
        .storeAddress(owner)
        .storeDict(positions)
        .storeInt(0, 64)
        .storeUint(0, 3)
        .endCell();
}

fun market(admin: address, supply: int, borrow: int): cell {
    val empty = beginCell().endCell();
    val config = beginCell()
        .storeDict(null)
        .storeInt(-1, 8)
        .storeAddress(admin)
        .storeRef(empty)
        .storeDict(null)
        .storeAddress(admin)
        .endCell();
    var assets = createEmptyDict();
    val rates = beginCell()
        .storeUint(1000000000000, 64)
        .storeUint(1000000000000, 64)
        .storeInt(supply, 64)
        .storeInt(borrow, 64)
        .storeUint(1750000000, 32)
        .storeUint(0, 128)
        .storeUint(0, 128);
    assets.uDictSetBuilder(256, 42, rates);
    return beginCell().storeRef(empty).storeRef(empty).storeRef(config).storeDict(assets).endCell();
}
