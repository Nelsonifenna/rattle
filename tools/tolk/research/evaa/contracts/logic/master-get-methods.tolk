import "@stdlib/tvm-dicts"
import "addr-calc"
import "master-utils"
import "utils"
import "../constants/constants"
import "../constants/fees"
import "../data/asset-dynamics-packer"
import "../data/basic-types"
import "../data/oracles-info"

// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"

import "../external/ton"
import "../messages/liquidate-message"
import "../messages/supply-message"
import "../messages/supply-withdraw-message"
import "../storage/master-storage"
import "../storage/master-upgrade"


get fun getCollateralQuote(
    borrow_asset_id: int,
    borrow_liquidate_amount: int,
    collateral_asset_id: int,
    prices_packed: dict,
): int {
    var (
        _,
        _,
        asset_config_collection: dict,
        _,
        _,
        _,
        _,
        asset_dynamics_collection: dict,
        supervisor: slice,
    ) = `master::storage::load`();
    var (result: int, _) = get_collateral_quote(
        asset_config_collection,
        borrow_asset_id,
        borrow_liquidate_amount,
        collateral_asset_id,
        prices_packed,
    );
    return result;
}

get fun getUpdatedRates(
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    asset_id: int,
    time_elapsed: int,
): (int, int) {
    return get_current_rates(
        asset_config_collection,
        asset_dynamics_collection,
        asset_id,
        time_elapsed,
    );
}

get fun getUpdatedRatesForAllAssets(time_elapsed: int): dict {
    var (
        meta: dict,
        update_config: dict,
        asset_config_collection: dict,
        if_active: int,
        oracles_info: dict,
        admin: slice,
        tokens_keys: dict,
        asset_dynamics_collection: dict,
        supervisor: slice,
    ) = `master::storage::load`();
    var (
        asset_id: int,
        asset_dynamics: slice,
        flag: int,
    ) = asset_dynamics_collection.evaaFirst(256);
    var rates: dict = createEmptyDict();
    while (flag != 0) {
        var (cumulative_supply_rate, cumulative_borrow_rate) = get_current_rates(
            asset_config_collection,
            asset_dynamics_collection,
            asset_id,
            time_elapsed,
        );
        var cumulative_asset_rates: slice = beginCell()
            .store_sb_rate(cumulative_supply_rate)
            .store_sb_rate(cumulative_borrow_rate)
            .endCell()!
            .beginParse();
        rates.evaaSet(256, asset_id, cumulative_asset_rates);
        (asset_id, asset_dynamics, flag) = asset_dynamics_collection.evaaNext(256, asset_id);
    }
    return (rates);
}

get fun getAssetRates(asset_id: int): (int, int) {
    var (
        _,
        _,
        asset_config_collection: dict,
        _,
        _,
        _,
        _,
        asset_dynamics_collection: dict,
        supervisor: slice,
    ) = `master::storage::load`();
    var (supply_rate, borrow_rate) = get_asset_interests(
        asset_config_collection,
        asset_dynamics_collection,
        asset_id,
    );
    return (supply_rate, borrow_rate);
}

get fun get_assets_rates(): dict {
    var (
        meta: dict,
        update_config: dict,
        asset_config_collection: dict,
        if_active: int,
        oracles_info: dict,
        admin: slice,
        tokens_keys: dict,
        asset_dynamics_collection: dict,
        supervisor: slice,
    ) = `master::storage::load`();
    var (
        asset_id: int,
        asset_dynamics: slice,
        flag: int,
    ) = asset_dynamics_collection.evaaFirst(256);
    var rates: dict = createEmptyDict();
    while (flag != 0) {
        var (supply_rate, borrow_rate) = get_asset_interests(
            asset_config_collection,
            asset_dynamics_collection,
            asset_id,
        );
        var asset_rates: slice = beginCell()
            .store_sb_rate(supply_rate)
            .store_sb_rate(borrow_rate)
            .endCell()!
            .beginParse();
        rates.evaaSet(256, asset_id, asset_rates);
        (asset_id, asset_dynamics, flag) = asset_dynamics_collection.evaaNext(256, asset_id);
    }
    return (rates);
}

get fun getAssetReserves(asset_id: int): int {
    var (
        _,
        _,
        asset_config_collection: dict,
        _,
        _,
        _,
        _,
        asset_dynamics_collection: dict,
        supervisor: slice,
    ) = `master::storage::load`();
    return get_asset_reserves(asset_config_collection, asset_dynamics_collection, asset_id);
}

get fun get_assets_reserves(): dict {
    var (
        meta: dict,
        update_config: dict,
        asset_config_collection: dict,
        if_active: int,
        oracles_info: dict,
        admin: slice,
        tokens_keys: dict,
        asset_dynamics_collection: dict,
        supervisor: slice,
    ) = `master::storage::load`();
    var (
        asset_id: int,
        asset_dynamics: slice,
        flag: int,
    ) = asset_dynamics_collection.evaaFirst(256);
    var reserves: dict = createEmptyDict();
    while (flag != 0) {
        var reserve: int = get_asset_reserves(
            asset_config_collection,
            asset_dynamics_collection,
            asset_id,
        );
        var asset_reserve: slice = beginCell().storeInt(reserve, 65).endCell()!.beginParse();
        reserves.evaaSet(256, asset_id, asset_reserve);
        (asset_id, asset_dynamics, flag) = asset_dynamics_collection.evaaNext(256, asset_id);
    }
    return (reserves);
}

get fun getAssetTotals(asset_id: int): (int, int) {
    var (
        _,
        _,
        asset_config_collection: dict,
        _,
        _,
        _,
        _,
        asset_dynamics_collection: dict,
        supervisor: slice,
    ) = `master::storage::load`();
    var (total_supply, total_borrow) = get_asset_totals(
        asset_config_collection,
        asset_dynamics_collection,
        asset_id,
    );
    return (total_supply, total_borrow);
}

get fun getAssetsData(): dict {
    var (
        meta: dict,
        update_config: dict,
        asset_config_collection: dict,
        if_active: int,
        oracles_info: dict,
        admin: slice,
        tokens_keys: dict,
        asset_dynamics_collection: dict,
        supervisor: slice,
    ) = `master::storage::load`();
    return (asset_dynamics_collection);
}

get fun getAssetsConfig(): dict {
    var (
        meta: dict,
        update_config: dict,
        asset_config_collection: dict,
        if_active: int,
        oracles_info: dict,
        admin: slice,
        tokens_keys: dict,
        asset_dynamics_collection: dict,
        supervisor: slice,
    ) = `master::storage::load`();
    return (asset_config_collection);
}

get fun getConfig(): dict {
    var ds: slice = contract.getData()!.beginParse();
    var meta: dict = ds.loadRef();
    var upgrade_config: dict = ds.loadRef();
    var marketConfig: dict = ds.loadRef();
    return (beginCell()
        .storeRef(meta!)
        .storeRef(upgrade_config!)
        .storeRef(marketConfig!)
        .endCell());
}

get fun getStore(): dict {
    return (contract.getData());
}

get fun getUIVariables(): (dict, dict, dict, dict) {
    var config: dict = getConfig();
    var asset_dynamics_collection: dict = getAssetsData();
    var assets_rates: dict = get_assets_rates();
    var assets_reserves: dict = get_assets_reserves();
    return (asset_dynamics_collection, config, assets_rates, assets_reserves);
}

get fun get_user_address(owner_address: slice): slice {
    return calculate_user_address(BLANK_CODE(), owner_address, 0);
}

get fun get_user_subaccount_address(owner_address: slice, subaccount_id: int): slice {
    return calculate_user_address(BLANK_CODE(), owner_address, subaccount_id);
}

get fun claim_asset_reserves_min_attachment(fwd_fee: int): int {
    var fwd_fee_upper_bound: int = modest_fwd_fee_estimation(fwd_fee);
    return fwd_fee_upper_bound + `fee::claim_asset_reserves` +
        `constants::jetton_send_ton_attachment`;
}

get fun dummy_supply_user_message(): dict {
    return pack_supply_user_message(
        1111,
        22222,
        333333,
        4444444,
        55555555,
        666666666,
        7777777777,
        88888888888,
        999999999999,
        88888888888,
        7777777777,
        beginCell().endCell(),
        1,
        0,
        null,
        0,
        null,
    );
}

get fun supply_min_attachment(fwd_fee: int, supply_user_message: dict): int {
    var fwd_fee_upper_bound: int = modest_fwd_fee_estimation(fwd_fee);
    return 2 * fwd_fee_upper_bound +
        cell_fwd_fee(
            get_current_workchain(),
            supply_user_message,
        ) +
        `fee::user_upgrade` +
        `fee::incoming_asset` +
        `fee::supply_user` +
        `fee::supply_success` +
        `fee::min_tons_for_storage`;
}

get fun withdraw_min_attachment(fwd_fee: int, withdraw_user_message: dict): int {
    var fwd_fee_upper_bound: int = modest_fwd_fee_estimation(fwd_fee);
    return 4 * fwd_fee_upper_bound +
        cell_fwd_fee(
            get_current_workchain(),
            withdraw_user_message,
        ) +
        `fee::user_upgrade` +
        `fee::withdraw_master` +
        `fee::withdraw_user` +
        `fee::withdraw_collateralized` +
        `fee::withdraw_success` +
        `constants::jetton_send_ton_attachment` +
        `fee::min_tons_for_storage`;
}

get fun dummy_liquidate_user_message(): dict {
    var (
        _,
        _,
        asset_config_collection: dict,
        _,
        _,
        _,
        _,
        asset_dynamics_collection: dict,
        supervisor: slice,
    ) = `master::storage::load`();

    return pack_liquidate_user_message(
        1111,
        asset_config_collection,
        asset_dynamics_collection,
        22222,
        333333,
        currentAddressSlice(),
        44444,
        555555,
        beginCell().endCell(),
        beginCell().endCell(),
        1,
        null,
        0,
    );
}

get fun liquidate_min_attachment(fwd_fee: int, liquidate_user_message: dict): int {
    var fwd_fee_upper_bound: int = modest_fwd_fee_estimation(fwd_fee);
    return 4 * fwd_fee_upper_bound +
        cell_fwd_fee(
            get_current_workchain(),
            liquidate_user_message,
        ) +
        `fee::user_upgrade` +
        `fee::liquidate_master` +
        `fee::liquidate_user` +
        `fee::liquidate_satisfied` +
        `fee::liquidate_fail` +
        `constants::jetton_send_ton_attachment` +
        `fee::min_tons_for_storage`;
}

get fun get_asset_total_principals(asset_id: int): (int, int) {
    var (
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        asset_dynamics_collection: dict,
        supervisor: slice,
    ) = `master::storage::load`();
    var (
        _,
        _,
        total_supply_principal: int,
        total_borrow_principal: int,
        _,
        _,
        _,
        _,
        _,
    ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, asset_id);
    return (total_supply_principal, total_borrow_principal);
}

get fun dummy_supply_withdraw_user_message(): dict {
    var (
        _,
        _,
        asset_config_collection: dict,
        _,
        _,
        _,
        _,
        asset_dynamics_collection: dict,
        supervisor: slice,
    ) = `master::storage::load`();

    return pack_supply_withdraw_user_message(
        1111,
        333333,
        22222,
        333333,
        22222,
        currentAddressSlice(),
        beginCell().endCell(),
        asset_config_collection,
        asset_dynamics_collection,
        0,
        beginCell().endCell(),
        1,
        (-1),
        (-1),
    );
}

get fun supply_withdraw_min_attachment(fwd_fee: int, supply_withdraw_user_message: dict): int {
    var fwd_fee_upper_bound: int = modest_fwd_fee_estimation(fwd_fee);
    return 4 * fwd_fee_upper_bound +
        cell_fwd_fee(
            get_current_workchain(),
            supply_withdraw_user_message,
        ) +
        `fee::user_upgrade` +
        `fee::incoming_asset` +
        `fee::supply_withdraw_master` +
        `fee::supply_withdraw_user` +
        `fee::supply_withdraw_satisfied` +
        `fee::supply_withdraw_success` +
        `constants::jetton_send_ton_attachment` +
        `fee::min_tons_for_storage`;
}

get fun get_asset_balance(asset_id: int): int {
    var (
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        asset_dynamics_collection: dict,
        supervisor: slice,
    ) = `master::storage::load`();
    var (
        _,
        _,
        _,
        _,
        _,
        balance: int,
        _,
        _,
        _,
    ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, asset_id);
    return balance;
}

get fun get_asset_liquidity_by_id(asset_id: int): int {
    var (
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        asset_dynamics_collection: dict,
        supervisor: slice,
    ) = `master::storage::load`();
    var (
        s_rate: int,
        b_rate: int,
        total_supply_principal: int,
        total_borrow_principal: int,
        _,
        asset_balance: int,
        _,
        _,
        _,
    ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, asset_id);
    return (asset_balance);
}

get fun get_asset_liquidity_minus_reserves_by_id(asset_id: int): int {
    var (
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        asset_dynamics_collection: dict,
        supervisor: slice,
    ) = `master::storage::load`();
    var (
        s_rate: int,
        b_rate: int,
        total_supply_principal: int,
        total_borrow_principal: int,
        _,
        asset_balance: int,
        _,
        _,
        _,
    ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, asset_id);
    return get_asset_liquidity_minus_reserves(
        total_supply_principal,
        total_borrow_principal,
        s_rate,
        b_rate,
        asset_balance,
    );
}

get fun get_asset_sb_rate(asset_id: int): (int, int) {
    var (
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        asset_dynamics_collection: dict,
        supervisor: slice,
    ) = `master::storage::load`();
    var (
        s_rate: int,
        b_rate: int,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
    ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, asset_id);
    return (s_rate, b_rate);
}

get fun get_active(): int {
    var (
        _,
        _,
        _,
        if_active: int,
        _,
        _,
        _,
        _,
        supervisor: slice,
    ) = `master::storage::load`();
    return if_active;
}

get fun getTokensKeys(): dict {
    var (
        _,
        _,
        _,
        _,
        _,
        _,
        tokens_keys: dict,
        _,
        supervisor: slice,
    ) = `master::storage::load`();
    return (tokens_keys);
}

get fun getLastUserScVersion(): int {
    var (
        _,
        upgrade_config: dict,
        _,
        _,
        _,
        _,
        _,
        _,
        supervisor: slice,
    ) = `master::storage::load`();
    var (
        master_version: int,
        user_version: int,
        timeout: int,
        update_time: int,
        freeze_time: int,
        user_code: dict,
        new_master_code: dict,
        new_user_code: dict,
    ) = unpack_upgrade_config(upgrade_config);
    return user_version;
}

get fun getUpgradeConfig(): (
    int,
    int,
    int,
    int,
    int,
    dict,
    dict,
    dict,
) {
    var (
        _,
        upgrade_config: dict,
        _,
        _,
        _,
        _,
        _,
        _,
        supervisor: slice,
    ) = `master::storage::load`();
    return unpack_upgrade_config(upgrade_config);
}

get fun get_asset_tracking_info(asset_id: int): (int, int, int) {
    var (
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        asset_dynamics_collection: dict,
        supervisor: slice,
    ) = `master::storage::load`();
    var (
        _,
        _,
        _,
        _,
        last_accrual: int,
        _,
        tracking_supply_index: int,
        tracking_borrow_index: int,
        _,
    ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, asset_id);
    return (tracking_supply_index, tracking_borrow_index, last_accrual);
}

get fun get_supervisor(): slice {
    var (
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        supervisor: slice,
    ) = `master::storage::load`();
    return (supervisor);
}

get fun get_oracles_info(): (
    slice,
    dict,
    int,
    int,
    int,
    int,
) {
    var (
        _,
        _,
        _,
        _,
        oracles_config: dict,
        _,
        _,
        _,
        _,
    ) = `master::storage::load`();
    var (
        pyth_address: slice,
        feeds_data: dict,
        prices_ttl: int,
        pyth_compute_base_gas: int,
        pyth_compute_per_update_gas: int,
        pyth_single_update_fee: int,
    ) = parse_oracles_info(oracles_config!.beginParse());
    return (
        pyth_address,
        feeds_data,
        prices_ttl,
        pyth_compute_base_gas,
        pyth_compute_per_update_gas,
        pyth_single_update_fee,
    );
}
