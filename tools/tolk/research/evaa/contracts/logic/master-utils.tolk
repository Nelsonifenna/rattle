import "@stdlib/tvm-dicts"
import "utils"
import "../constants/constants"
import "../data/asset-config-packer"

import "../data/asset-dynamics-packer"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"

import "../external/ton"
import "../storage/user-storage"

fun get_asset_interests(
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    asset_id: int,
): (int, int) {
    var (
        asset_s_rate,
        asset_b_rate,
        total_supply_principal,
        total_borrow_principal,
        last_accrual,
        asset_balance,
        _,
        _,
        _,
    ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, asset_id);

    var (
        jw_address_hash: int,
        decimals: int,
        _,
        _,
        _,
        base_borrow_rate: int,
        borrow_rate_slope_low: int,
        borrow_rate_slope_high: int,
        supply_rate_slope_low: int,
        supply_rate_slope_high: int,
        target_utilization: int,
        origination_fee: int,
        dust: int,
        _,
        reserve_factor: int,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
    ) = `asset_config_collection:get_unpacked`(asset_config_collection, asset_id);

    var total_supply: int = present_value_supply_calc(asset_s_rate, total_supply_principal);
    var total_borrow: int = present_value_borrow_calc(asset_b_rate, total_borrow_principal);
    var utilization: int = 0;
    var supply_interest: int = 0;
    var borrow_interest: int = 0;

    if (total_supply == 0) {
        utilization = 0;
    } else {
        utilization = total_borrow * `constants::factor_scale` / total_supply;
    }

    if (utilization <= target_utilization) {
        borrow_interest = base_borrow_rate +
            mulDivFloor(borrow_rate_slope_low, utilization, `constants::factor_scale`);
    } else {
        borrow_interest = base_borrow_rate +
            mulDivFloor(borrow_rate_slope_low, target_utilization, `constants::factor_scale`) +
            mulDivFloor(
                borrow_rate_slope_high,
                (utilization - target_utilization),
                `constants::factor_scale`,
            );
    }

    supply_interest = borrow_interest
        .scaled(utilization, `constants::factor_scale`)
        .scaled(`constants::reserve_scale` - reserve_factor, `constants::reserve_scale`);
    return (supply_interest, borrow_interest);
}

fun get_current_rates(
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    asset_id: int,
    time_elapsed: int,
): (int, int) {
    var (
        s_rate,
        b_rate,
        total_supply_principal,
        total_borrow_principal,
        last_accrual,
        asset_balance,
        _,
        _,
        _,
    ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, asset_id);

    if (time_elapsed > 0) {
        var (supply_rate: int, borrow_rate: int) = get_asset_interests(
            asset_config_collection,
            asset_dynamics_collection,
            asset_id,
        );
        var updated_s_rate: int = s_rate +
            mulDivFloor(s_rate, supply_rate * time_elapsed, `constants::factor_scale`);
        var updated_b_rate: int = b_rate +
            mulDivFloor(b_rate, borrow_rate * time_elapsed, `constants::factor_scale`);

        return (updated_s_rate, updated_b_rate);
    }
    return (s_rate, b_rate);
}

fun accrue_tracking_indexes(
    tracking_supply_index: int,
    tracking_borrow_index: int,
    last_accrual: int,
    total_supply: int,
    total_borrow: int,
    decimals: int,
    min_principal_for_rewards: int,
    base_tracking_supply_speed: int,
    base_tracking_borrow_speed: int,
): (int, int) {
    if ((blockchain.now() - last_accrual > 0) & (min_principal_for_rewards > 0)) {
        var timeElapsed: int = blockchain.now() - last_accrual;
        if (total_supply >= min_principal_for_rewards) {
            tracking_supply_index += mulDivFloor(
                base_tracking_supply_speed * timeElapsed,
                fast_dec_pow(decimals),
                total_supply,
            );
        }
        if (total_borrow >= min_principal_for_rewards) {
            tracking_borrow_index += mulDivFloor(
                base_tracking_borrow_speed * timeElapsed,
                fast_dec_pow(decimals),
                total_borrow,
            );
        }
    }
    return (tracking_supply_index, tracking_borrow_index);
}

fun update_master_lm_indexes(assets_config_collection: dict, dynamics_collection: dict): dict {
    var new_assets_dynamics_collection: dict = createEmptyDict();

    var (asset_id: int, asset_dynamics: slice, flag: int) = dynamics_collection.evaaFirst(256);
    while (flag != 0) {
        var (
            asset_s_rate: int,
            asset_b_rate: int,
            total_supply_principal: int,
            total_borrow_principal: int,
            last_accrual: int,
            token_balance: int,
            old_tracking_supply_index: int,
            old_tracking_borrow_index: int,
            awaited_supply: int,
        ) = unpack_asset_dynamics(asset_dynamics);

        var (asset_slice: slice, _) = assets_config_collection.evaaGet(256, asset_id);

        var (
            _,
            decimals: int,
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
            min_principal_for_rewards: int,
            base_tracking_supply_speed: int,
            base_tracking_borrow_speed: int,
            _,
            _,
            _,
            _,
        ) = unpack_asset_config(asset_slice);

        var (tracking_supply_index: int, tracking_borrow_index: int) = accrue_tracking_indexes(
            old_tracking_supply_index,
            old_tracking_borrow_index,
            last_accrual,
            total_supply_principal,
            total_borrow_principal,
            decimals,
            min_principal_for_rewards,
            base_tracking_supply_speed,
            base_tracking_borrow_speed,
        );

        var time_elapsed: int = blockchain.now() - last_accrual;
        (asset_s_rate, asset_b_rate) = get_current_rates(
            assets_config_collection,
            dynamics_collection,
            asset_id,
            time_elapsed,
        );

        var asset_dynamics_new: dict = pack_asset_dynamics(
            asset_s_rate,
            asset_b_rate,
            total_supply_principal,
            total_borrow_principal,
            blockchain.now(),
            token_balance,
            tracking_supply_index,
            tracking_borrow_index,
            awaited_supply,
        );

        new_assets_dynamics_collection.evaaSet(256, asset_id, asset_dynamics_new!.beginParse());

        (asset_id, asset_dynamics, flag) = dynamics_collection.evaaNext(256, asset_id);
    }
    return new_assets_dynamics_collection;
}

fun dict.update_old_rates_and_provided_asset_id(
    mutate self,
    asset_config_collection: dict,
    required_asset_id1: int,
    required_asset_id2: int,
): void {
    var (asset_id: int, asset_dynamics: slice, flag: int) = self.evaaFirst(256);
    while (flag != 0) {
        var (
            asset_s_rate: int,
            asset_b_rate: int,
            total_supply_principal: int,
            total_borrow_principal: int,
            last_accrual: int,
            token_balance: int,
            tracking_supply_index: int,
            tracking_borrow_index: int,
            awaited_supply: int,
        ) = unpack_asset_dynamics(asset_dynamics);

        var is_required_asset: bool = (asset_id == required_asset_id1) |
            (asset_id == required_asset_id2);
        var time_elapsed: int = blockchain.now() - last_accrual;
        if (
            (time_elapsed > 0) &
            ((is_required_asset) | (time_elapsed > `constants::consider_rates_old_after`))
        ) {
            (asset_s_rate, asset_b_rate) = get_current_rates(
                asset_config_collection,
                self,
                asset_id,
                time_elapsed,
            );

            var (
                _,
                decimals: int,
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
                min_principal_for_rewards: int,
                base_tracking_supply_speed: int,
                base_tracking_borrow_speed: int,
                _,
                _,
                _,
                _,
            ) = `asset_config_collection:get_unpacked`(asset_config_collection, asset_id);

            (tracking_supply_index, tracking_borrow_index) = accrue_tracking_indexes(
                tracking_supply_index,
                tracking_borrow_index,
                last_accrual,
                total_supply_principal,
                total_borrow_principal,
                decimals,
                min_principal_for_rewards,

                base_tracking_supply_speed,
                base_tracking_borrow_speed,
            );

            self.`asset_dynamics_collection:set_packed`(
                asset_id,
                asset_s_rate,
                asset_b_rate,
                total_supply_principal,
                total_borrow_principal,
                blockchain.now(),
                token_balance,
                tracking_supply_index,
                tracking_borrow_index,
                awaited_supply,
            );
        }

        (asset_id, asset_dynamics, flag) = self.evaaNext(256, asset_id);
    }

    return;
}

fun get_asset_reserves_direct(
    asset_balance: int,
    s_rate: int,
    total_supply_principal: int,
    b_rate: int,
    total_borrow_principal: int,
): int {
    var total_supply: int = present_value_supply_calc(s_rate, total_supply_principal);
    var total_borrow: int = present_value_borrow_calc(b_rate, total_borrow_principal);
    return (asset_balance - total_supply + total_borrow);
}

fun get_asset_reserves(
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    asset_id: int,
): int {
    var (
        _,
        _,
        total_supply_principal,
        total_borrow_principal,
        last_accrual,
        asset_balance,
        _,
        _,
        _,
    ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, asset_id);

    var (s_rate: int, b_rate: int) = get_current_rates(
        asset_config_collection,
        asset_dynamics_collection,
        asset_id,
        blockchain.now() - last_accrual,
    );
    return get_asset_reserves_direct(
        asset_balance,
        s_rate,
        total_supply_principal,
        b_rate,
        total_borrow_principal,
    );
}

fun get_asset_liquidity(
    total_supply_principal: int,
    total_borrow_principal: int,
    s_rate: int,
    b_rate: int,
): int {
    var total_supply: int = present_value_supply_calc(s_rate, total_supply_principal);
    var total_borrow: int = present_value_borrow_calc(b_rate, total_borrow_principal);
    return total_supply - total_borrow;
}

fun get_asset_liquidity_minus_reserves(
    total_supply_principal: int,
    total_borrow_principal: int,
    s_rate: int,
    b_rate: int,
    token_balance: int,
): int {
    var total_supply: int = present_value_supply_calc(s_rate, total_supply_principal);
    var total_borrow: int = present_value_borrow_calc(b_rate, total_borrow_principal);
    return min(total_supply - total_borrow, token_balance);
}

fun get_asset_totals(
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    asset_id: int,
): (int, int) {
    var (
        _,
        _,
        total_supply_principal,
        total_borrow_principal,
        last_accrual,
        _,
        _,
        _,
        _,
    ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, asset_id);

    var (s_rate: int, b_rate: int) = get_current_rates(
        asset_config_collection,
        asset_dynamics_collection,
        asset_id,
        blockchain.now() - last_accrual,
    );
    var total_supply: int = present_value_supply_calc(s_rate, total_supply_principal);
    var total_borrow: int = present_value_borrow_calc(b_rate, total_borrow_principal);
    return (total_supply, total_borrow);
}
