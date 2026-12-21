import "@stdlib/tvm-dicts"
import "../data/basic-types"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"


fun unpack_asset_config(asset_config: slice): (
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
) {
    var jw_address_hash: int = asset_config.loadUint(256);
    var decimals: int = asset_config.loadUint(8);

    var asset_config_params_packed: dict = asset_config.loadRef();
    var asset_config_params: slice = asset_config_params_packed!.beginParse();

    var collateral_factor: int = asset_config_params.loadUint(16);
    var liquidation_threshold: int = asset_config_params.loadUint(16);
    var liquidation_bonus: int = asset_config_params.loadUint(16);
    var base_borrow_rate: int = asset_config_params.loadUint(64);
    var borrow_rate_slope_low: int = asset_config_params.loadUint(64);
    var borrow_rate_slope_high: int = asset_config_params.loadUint(64);
    var supply_rate_slope_low: int = asset_config_params.loadUint(64);
    var supply_rate_slope_high: int = asset_config_params.loadUint(64);
    var target_utilization: int = asset_config_params.loadUint(64);
    var origination_fee: int = asset_config_params.loadUint(64);
    var dust_value: int = asset_config_params.loadUint(64);
    var max_total_supply: int = asset_config_params.loadUint(64);
    var reserve_factor: int = asset_config_params.loadUint(16);
    var liquidation_reserve_factor: int = asset_config_params.loadUint(16);
    var min_principal_for_rewards: int = asset_config_params.loadUint(64);
    var base_tracking_supply_speed: int = asset_config_params.loadUint(64);
    var base_tracking_borrow_speed: int = asset_config_params.loadUint(64);
    var borrow_cap: int = asset_config_params.loadInt(64);
    var he_category: int = asset_config_params.loadUint(8);
    var he_collateral_factor: int = asset_config_params.loadUint(16);
    var he_liquidation_threshold: int = asset_config_params.loadUint(16);

    return (
        jw_address_hash,
        decimals,
        collateral_factor,
        liquidation_threshold,
        liquidation_bonus,
        base_borrow_rate,
        borrow_rate_slope_low,
        borrow_rate_slope_high,
        supply_rate_slope_low,
        supply_rate_slope_high,
        target_utilization,
        origination_fee,
        dust_value,
        max_total_supply,
        reserve_factor,
        liquidation_reserve_factor,
        min_principal_for_rewards,
        base_tracking_supply_speed,
        base_tracking_borrow_speed,
        borrow_cap,
        he_category,
        he_collateral_factor,
        he_liquidation_threshold,
    );
}

fun pack_asset_config(
    jw_address_hash: int,
    decimals: int,
    collateral_factor: int,
    liquidation_threshold: int,
    liquidation_bonus: int,
    base_borrow_rate: int,
    borrow_rate_slope_low: int,
    borrow_rate_slope_high: int,
    supply_rate_slope_low: int,
    supply_rate_slope_high: int,
    target_utilization: int,
    origination_fee: int,
    dust_value: int,
    max_total_supply: int,
    reserve_factor: int,
    liquidation_reserve_factor: int,
    min_principal_for_rewards: int,
    base_tracking_supply_speed: int,
    base_tracking_borrow_speed: int,
    borrow_cap: int,
    he_category: int,
    he_collateral_factor: int,
    he_liquidation_threshold: int,
): dict {
    return beginCell()
        .storeUint(jw_address_hash, 256)
        .storeUint(decimals, 8)
        .storeRef(
            beginCell()
                .storeUint(collateral_factor, 16)
                .storeUint(liquidation_threshold, 16)
                .storeUint(liquidation_bonus, 16)
                .storeUint(base_borrow_rate, 64)
                .storeUint(borrow_rate_slope_low, 64)
                .storeUint(borrow_rate_slope_high, 64)
                .storeUint(supply_rate_slope_low, 64)
                .storeUint(supply_rate_slope_high, 64)
                .storeUint(target_utilization, 64)
                .storeUint(origination_fee, 64)
                .storeUint(dust_value, 64)
                .storeUint(max_total_supply, 64)
                .storeUint(reserve_factor, 16)
                .storeUint(liquidation_reserve_factor, 16)
                .storeUint(min_principal_for_rewards, 64)
                .storeUint(base_tracking_supply_speed, 64)
                .storeUint(base_tracking_borrow_speed, 64)
                .storeInt(borrow_cap, 64)
                .storeUint(he_category, 8)
                .storeUint(he_collateral_factor, 16)
                .storeUint(he_liquidation_threshold, 16)
                .endCell(),
        )
        .endCell();
}

fun `asset_config_collection:get_unpacked`(asset_config_collection: dict, asset_id: int): (
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
) {
    var (asset_config: slice, _) = asset_config_collection.evaaGet(256, asset_id);
    return unpack_asset_config(asset_config);
}

fun `asset_config_collection:get_jetton_wallet`(asset_config_collection: dict, asset_id: int): int {
    var (asset_config: slice, _) = asset_config_collection.evaaGet(256, asset_id);
    var (
        jetton_wallet: int,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
    ) = unpack_asset_config(asset_config);
    return jetton_wallet;
}

fun `asset_config_collection:decimals`(asset_config_collection: dict, asset_id: int): int {
    var (asset_config: slice, _) = asset_config_collection.evaaGet(256, asset_id);

    asset_config.load_address_hash();
    return asset_config.preloadUint(8);
}
