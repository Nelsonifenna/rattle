// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"

const `user_state::free` = 0
const `user_state::doing_supply_withdraw` = -(2 << 50) + 1

@method_id(0x13001)
fun `user::storage::pack_init`(
    user_version: int,
    master_address: slice,
    owner_address: slice,
    user_principals: dict,
    state: int,
): dict {
    return beginCell()
        .storeCoins(user_version)
        .storeSlice(master_address)
        .storeSlice(owner_address)
        .storeDict(user_principals)
        .storeInt(state, 64)
        .endCell();
}

@method_id(0x130)
fun `user::storage::pack`(
    user_version: int,
    master_address: slice,
    owner_address: slice,
    user_principals: dict,
    state: int,
    user_rewards: dict,
    backup_cell_1: dict,
    backup_cell_2: dict,
): cell {
    return beginCell()
        .storeCoins(user_version)
        .storeSlice(master_address)
        .storeSlice(owner_address)
        .storeDict(user_principals)
        .storeInt(state, 64)
        .storeDict(user_rewards)
        .storeMaybeRef(backup_cell_1)
        .storeMaybeRef(backup_cell_2)
        .endCell();
}

@method_id(0x133)
fun `user::storage::save`(
    user_version: int,
    master_address: slice,
    owner_address: slice,
    user_principals: dict,
    state: int,
    user_rewards: dict,
    backup_cell_1: dict,
    backup_cell_2: dict,
) {
    contract.setData(
        `user::storage::pack`(
            user_version,
            master_address,
            owner_address,
            user_principals,
            state,
            user_rewards,
            backup_cell_1,
            backup_cell_2,
        ),
    );
}

fun `user::storage::load`(): (
    int,
    slice,
    slice,
    dict,
    int,
    dict,
    dict,
    dict,
) {
    var ds: slice = contract.getData()!.beginParse();
    var code_version: int = ds.loadCoins();
    var master_address: slice = ds.loadMsgAddress();
    var owner_address: slice = ds.loadMsgAddress();
    var user_principals: dict = ds.loadDict();
    var state: int = ds.loadInt(64);
    var user_rewards: dict = ds.loadDict();
    var backup_cell_1: dict = ds.loadMaybeRef();
    var backup_cell_2: dict = ds.loadMaybeRef();
    return (
        code_version,
        master_address,
        owner_address,
        user_principals,
        state,
        user_rewards,
        backup_cell_1,
        backup_cell_2,
    );
}

fun `user::storage::load_principals`(): dict {
    var (
        _,
        _,
        _,
        user_principals: dict,
        _,
        _,
        _,
        _,
    ) = `user::storage::load`();
    return user_principals;
}
