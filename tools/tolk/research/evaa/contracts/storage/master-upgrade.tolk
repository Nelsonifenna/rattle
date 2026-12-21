// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "@stdlib/tvm-dicts"
import "../data/universal-dict"

fun pack_upgrade_config(
    master_code_version: int,
    user_code_version: int,
    timeout: int,
    update_time: int,
    freeze_time: int,
    user_code: dict,
    new_master_code: dict,
    new_user_code: dict,
): dict {
    return (beginCell()
        .storeCoins(master_code_version)
        .storeCoins(user_code_version)
        .storeUint(timeout, 32)
        .storeUint(update_time, 64)
        .storeUint(freeze_time, 64)
        .storeRef(user_code!)
        .storeMaybeRef(new_master_code)
        .storeMaybeRef(new_user_code)).endCell();
}

fun unpack_upgrade_config(config: dict): (
    int,
    int,
    int,
    int,
    int,
    dict,
    dict,
    dict,
) {
    var cs: slice = config!.beginParse();
    return (
        cs.loadCoins(),
        cs.loadCoins(),
        cs.loadUint(32),
        cs.loadUint(64),
        cs.loadUint(64),
        cs.loadRef(),
        cs.loadMaybeRef(),
        cs.loadMaybeRef(),
    );
}

fun `upgrade_config:user_code_version`(config: dict): int {
    var cs: slice = config!.beginParse();
    cs.loadCoins();
    return cs.loadCoins();
}

@method_id(0x153)
fun `master::upgrade::pack_universal_storage`(
    meta: dict,
    upgrade_config: dict,
    asset_config_collection: dict,
    if_active: int,
    oracles_info: dict,
    admin: slice,
    tokens_keys: dict,
    asset_dynamics_collection: dict,
): dict {
    var storage: dict = createEmptyDict();
    return storage;
}

@method_id(0x157)
fun `master::upgrade::unpack_universal_storage`(storage: dict): dict {
    var new_storage: builder = beginCell();

    var value: slice = `upgrade_storage:get!`(storage, stringSha256("meta"));
    new_storage = new_storage.storeRef(value.loadRef());

    value = `upgrade_storage:get!`(storage, stringSha256("upgrade_config"));
    new_storage = new_storage.storeRef(value.loadRef());

    var new_storage_ref: builder = beginCell();
    {
        var value: slice = `upgrade_storage:get!`(storage, stringSha256("asset_config_collection"));
        new_storage_ref = new_storage_ref.storeDict(value.loadDict());

        value = `upgrade_storage:get!`(storage, stringSha256("if_active"));
        new_storage_ref = new_storage_ref.storeInt(value.loadInt(8), 8);

        value = `upgrade_storage:get!`(storage, stringSha256("admin"));
        new_storage_ref = new_storage_ref.storeSlice(value);

        value = `upgrade_storage:get!`(storage, stringSha256("oracles_info"));
        new_storage_ref = new_storage_ref.storeSlice(value);

        value = `upgrade_storage:get!`(storage, stringSha256("tokens_keys"));
        new_storage_ref = new_storage_ref.storeDict(value.loadDict());
    }
    new_storage = new_storage.storeRef(new_storage_ref.endCell());

    value = `upgrade_storage:get!`(storage, stringSha256("asset_dynamics_collection"));
    new_storage = new_storage.storeDict(value.loadDict());

    return new_storage.endCell();
}
