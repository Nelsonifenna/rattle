// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"

fun `master::storage::pack`(
    meta: dict,
    upgrade_config: dict,
    asset_config_collection: dict,
    if_active: int,
    oracles_info: dict,
    admin: slice,
    tokens_keys: dict,
    asset_dynamics_collection: dict,
    supervisor: slice,
): cell {
    return (beginCell()
        .storeRef(meta!)
        .storeRef(upgrade_config!)
        .storeRef(
            beginCell()
                .storeDict(asset_config_collection)
                .storeInt(if_active, 8)
                .storeSlice(admin)
                .storeRef(oracles_info!)
                .storeDict(tokens_keys)
                .storeSlice(supervisor)
                .endCell(),
        )
        .storeDict(asset_dynamics_collection)
        .endCell());
}

fun `master::storage::save`(
    meta: dict,
    upgrade_config: dict,
    asset_config_collection: dict,
    if_active: int,
    oracles_info: dict,
    admin: slice,
    tokens_keys: dict,
    asset_dynamics_collection: dict,
    supervisor: slice,
) {
    contract.setData(
        `master::storage::pack`(
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
        ),
    );
}

fun `master::storage::load`(): (
    dict,
    dict,
    dict,
    int,
    dict,
    slice,
    dict,
    dict,
    slice,
) {
    var ds: slice = contract.getData()!.beginParse();
    var meta: dict = ds.loadRef();
    var upgrade_config: dict = ds.loadRef();
    var market_config: dict = ds.loadRef();
    var unpacked_marked_config: slice = market_config!.beginParse();
    var asset_config_collection: dict = unpacked_marked_config.loadDict();
    var if_active: int = unpacked_marked_config.loadInt(8);
    var admin: slice = unpacked_marked_config.loadMsgAddress();
    var oracles_config: dict = unpacked_marked_config.loadRef();
    var tokens_keys: dict = unpacked_marked_config.loadDict();
    var supervisor: slice = unpacked_marked_config.loadMsgAddress();
    unpacked_marked_config.assertEnd();
    var asset_dynamics_collection: dict = ds.loadDict();
    ds.assertEnd();
    return (
        meta,
        upgrade_config,
        asset_config_collection,
        if_active,
        oracles_config,
        admin,
        tokens_keys,
        asset_dynamics_collection,
        supervisor,
    );
}
