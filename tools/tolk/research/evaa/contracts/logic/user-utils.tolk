import "@stdlib/tvm-dicts"
import "master-utils"
import "utils"
import "../constants/constants"

import "../data/asset-config-packer"
import "../data/asset-dynamics-packer"

import "../data/basic-types"
import "../data/prices-packed"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"


fun get_principal(principals: dict, asset_id: int): int {
    var (cs: slice, f: int) = principals.evaaGet(256, asset_id);
    if (f != 0) {
        return preload_principal(cs);
    } else {
        return 0;
    }
}

fun dict.set_principal(mutate self, asset_id: int, new_principal: int): void {
    self = self.evaaSetBuilder(
        256,
        asset_id,
        beginCell().store_principal(new_principal),
    );
    return;
}

fun get_borrow_position_if_exist(principals: dict, asset_id: int): (int, int, int, int) {
    var (cs: slice, f: int) = principals.evaaGet(256, asset_id);
    if (f != 0) {
        var principal: int = cs.load_principal();
        if (cs.isEmpty()) {
            return (principal, -1, 0, 0);
        } else {
            var origination_fee_taken: int = cs.load_amount();
            var amount_borrowed_without_fee: int = cs.load_amount();
            var last_borrow_mc_block_seqno: int = cs.loadUint(64);

            return (
                principal,
                origination_fee_taken,
                amount_borrowed_without_fee,
                last_borrow_mc_block_seqno,
            );
        }
    } else {
        return (0, -1, 0, 0);
    }
}

fun dict.set_borrow_position(
    mutate self,
    asset_id: int,
    new_principal: int,
    origination_fee_taken: int,
    amount_borrowed_without_fee: int,
    last_borrow_mc_block_seqno: int,
): void {
    self = self.evaaSetBuilder(
        256,
        asset_id,
        beginCell()
            .store_principal(new_principal)
            .store_amount(origination_fee_taken)
            .store_amount(amount_borrowed_without_fee)
            .storeUint(last_borrow_mc_block_seqno, 64),
    );
    return;
}

fun `packed_principal:unpack`(principal_packed: slice): int {
    return preload_principal(principal_packed);
}

fun `is_principals:get_min`(principals: dict): (int, slice, int) {
    var (asset_id: int, principal_packed: slice, flag: int) = principals.evaaFirst(256);
    return (asset_id, principal_packed, flag);
}

fun `is_principals:get_next`(principals: dict, asset_id: int): (int, slice, int) {
    return principals.evaaNext(256, asset_id);
}

fun get_reward(rewards: dict, asset_id: int): (int, int) {
    var (rewards_packed: slice, found: int) = rewards.evaaGet(256, asset_id);
    var tracking_index: int = 0;
    var tracking_accrued: int = 0;
    if (found != 0) {
        tracking_index = rewards_packed.load_tracking_index();
        tracking_accrued = preload_tracking_index(rewards_packed);
    }
    return (tracking_index, tracking_accrued);
}

fun dict.set_reward(mutate self, asset_id: int, tracking_index: int, tracking_accrued: int): void {
    self = self.evaaSetBuilder(
        256,
        asset_id,
        beginCell().storeUint(tracking_index, 64).storeUint(tracking_accrued, 64),
    );
    return;
}

fun determine_he_category(categories: tuple, limit: tuple): int {
    var res: int = -1;
    var i: int = 0;
    repeat (categories.size()) {
        if ((limit.get(i) as int) == -1) {
            var cat: int = categories.get(i) as int;
            if (cat > 0) {
                if (res == -1) {
                    res = cat;
                } else {
                    if (res != cat) {
                        return -1;
                    }
                }
            } else {
                return -1;
            }
        }
        i += 1;
    }
    return res;
}

fun calculate_borrow_limit(he_cats: tuple, limit: tuple, he_limit: tuple): (int, int) {
    var he_cat: int = determine_he_category(he_cats, limit);
    var borrow_limit: int = 0;

    var i: int = 0;
    repeat (he_cats.size()) {
        var lim: int = limit.get(i) as int;
        if (lim >= 0) {
            borrow_limit += (he_cat == (he_cats.get(i) as int) ? (he_limit.get(i) as int) : lim);
        }
        i += 1;
    }

    return (borrow_limit, he_cat);
}

fun account_health_calc(
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    user_principals: dict,
    prices_packed: dict,
): (int, int) {
    var borrow_amount: int = 0;

    var he_cats: tuple = createEmptyTuple();
    var limit: tuple = createEmptyTuple();
    var he_limit: tuple = createEmptyTuple();

    var (asset_id: int, asset_value_principal_packed: slice, flag: int) = `is_principals:get_min`(
        user_principals,
    );
    while (flag != 0) {
        var asset_value_principal: int = `packed_principal:unpack`(asset_value_principal_packed);

        if (asset_value_principal != 0) {
            var price: int = `is_prices_packed:get`(prices_packed, asset_id);

            if (price == -1) {
                return (0, 0);
            }

            var (
                asset_s_rate,
                asset_b_rate,
                total_supply_principal,
                total_borrow_principal,
                last_accrual,
                token_balance,
                _,
                _,
                _,
            ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, asset_id);

            var (
                jw_address_hash: int,
                decimals: int,
                _,
                liquidation_threshold: int,
                _,
                base_borrow_rate: int,
                borrow_rate_slope_low: int,
                borrow_rate_slope_high: int,
                supply_rate_slope_low: int,
                supply_rate_slope_high: int,
                target_utilization: int,
                _,
                _,
                _,
                _,
                _,
                _,
                _,
                _,
                _,
                he_category: int,
                _,
                he_liquidation_threshold: int,
            ) = `asset_config_collection:get_unpacked`(asset_config_collection, asset_id);

            he_cats.push(he_category);

            if (asset_value_principal < 0) {
                borrow_amount += present_value_borrow_calc(
                    asset_b_rate,
                    mulDivCeil(-asset_value_principal, price, fast_dec_pow(decimals)),
                );
                limit.push(-1);
                he_limit.push(-1);
            } else {
                limit.push(
                    present_value_supply_calc(
                        asset_s_rate,
                        asset_value_principal * price * liquidation_threshold /
                            fast_dec_pow(decimals) /
                            `constants::asset_coefficient_scale`,
                    ),
                );
                he_limit.push(
                    present_value_supply_calc(
                        asset_s_rate,
                        asset_value_principal * price * he_liquidation_threshold /
                            fast_dec_pow(decimals) /
                            `constants::asset_coefficient_scale`,
                    ),
                );
            }
        }

        (asset_id, asset_value_principal_packed, flag) = `is_principals:get_next`(
            user_principals,
            asset_id,
        );
    }

    var (borrow_limit: int, _) = calculate_borrow_limit(he_cats, limit, he_limit);

    return (
        `constants::factor_scale` -
            mulDivFloor(borrow_limit, `constants::factor_scale`, borrow_amount),
        (-1),
    );
}

fun check_not_in_debt_at_all(
    user_principals: dict,
): int {
    var (asset_id: int, asset_value_principal_packed: slice, flag: int) = `is_principals:get_min`(
        user_principals,
    );
    while (flag != 0) {
        var asset_value_principal: int = `packed_principal:unpack`(asset_value_principal_packed);
        if (asset_value_principal < 0) {
            return 0;
        }
        (asset_id, asset_value_principal_packed, flag) = `is_principals:get_next`(
            user_principals,
            asset_id,
        );
    }
    return (-1);
}

fun is_liquidatable(
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    user_principals: dict,
    prices_packed: dict,
): (int, int, int, int) {
    var borrow_amount: int = 0;
    var supply_amount: int = 0;

    var he_cats: tuple = createEmptyTuple();
    var limit: tuple = createEmptyTuple();
    var he_limit: tuple = createEmptyTuple();

    var (asset_id: int, asset_value_principal_packed: slice, flag: int) = `is_principals:get_min`(
        user_principals,
    );
    while (flag != 0) {
        var asset_value_principal: int = `packed_principal:unpack`(asset_value_principal_packed);

        if (asset_value_principal != 0) {
            var price: int = `is_prices_packed:get`(prices_packed, asset_id);

            if (price == -1) {
                return (0, 0, 0, 0);
            }

            var (
                asset_s_rate,
                asset_b_rate,
                total_supply_principal,
                total_borrow_principal,
                last_accrual,
                token_balance,
                _,
                _,
                _,
            ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, asset_id);

            var (
                jw_address_hash: int,
                decimals: int,
                _,
                liquidation_threshold: int,
                _,
                base_borrow_rate: int,
                borrow_rate_slope_low: int,
                borrow_rate_slope_high: int,
                supply_rate_slope_low: int,
                supply_rate_slope_high: int,
                target_utilization: int,
                origination_fee: int,
                _,
                _,
                _,
                _,
                _,
                _,
                _,
                _,
                he_category: int,
                _,
                he_liquidation_threshold: int,
            ) = `asset_config_collection:get_unpacked`(asset_config_collection, asset_id);

            he_cats.push(he_category);

            if (asset_value_principal < 0) {
                borrow_amount += present_value_borrow_calc(
                    asset_b_rate,
                    mulDivCeil(-asset_value_principal, price, fast_dec_pow(decimals)),
                );
                limit.push(-1);
                he_limit.push(-1);
            } else {
                limit.push(
                    present_value_supply_calc(
                        asset_s_rate,
                        asset_value_principal * price * liquidation_threshold /
                            fast_dec_pow(decimals) /
                            `constants::asset_coefficient_scale`,
                    ),
                );
                he_limit.push(
                    present_value_supply_calc(
                        asset_s_rate,
                        asset_value_principal * price * he_liquidation_threshold /
                            fast_dec_pow(decimals) /
                            `constants::asset_coefficient_scale`,
                    ),
                );
                supply_amount += present_value_supply_calc(
                    asset_s_rate,
                    asset_value_principal * price / fast_dec_pow(decimals),
                );
            }
        }

        (asset_id, asset_value_principal_packed, flag) = `is_principals:get_next`(
            user_principals,
            asset_id,
        );
    }

    var (borrow_limit: int, _) = calculate_borrow_limit(he_cats, limit, he_limit);

    return ((borrow_limit < borrow_amount) as int, (-1), supply_amount, borrow_amount);
}

fun get_available_to_borrow(
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    user_principals: dict,
    prices_packed: dict,
): (int, int, int) {
    var borrow_amount: int = 0;

    var he_cats: tuple = createEmptyTuple();
    var limit: tuple = createEmptyTuple();
    var he_limit: tuple = createEmptyTuple();

    var (asset_id: int, asset_value_principal_packed: slice, flag: int) = `is_principals:get_min`(
        user_principals,
    );
    while (flag != 0) {
        var asset_value_principal: int = `packed_principal:unpack`(asset_value_principal_packed);

        if (asset_value_principal != 0) {
            var price: int = `is_prices_packed:get`(prices_packed, asset_id);
            if (price == -1) {
                return (-1, 0, -1);
            }

            var (
                asset_s_rate,
                asset_b_rate,
                total_supply_principal,
                total_borrow_principal,
                last_accrual,
                token_balance,
                _,
                _,
                _,
            ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, asset_id);

            var (
                jw_address_hash: int,
                decimals: int,
                collateral_factor: int,
                _,
                _,
                base_borrow_rate: int,
                borrow_rate_slope_low: int,
                borrow_rate_slope_high: int,
                supply_rate_slope_low: int,
                supply_rate_slope_high: int,
                target_utilization: int,
                origination_fee: int,
                _,
                _,
                _,
                _,
                _,
                _,
                _,
                _,
                he_category: int,
                he_collateral_factor: int,
                _,
            ) = `asset_config_collection:get_unpacked`(asset_config_collection, asset_id);

            he_cats.push(he_category);

            if (asset_value_principal < 0) {
                borrow_amount += mulDivCeil(
                    present_value_borrow_calc(asset_b_rate, -asset_value_principal),
                    price,
                    fast_dec_pow(decimals),
                );
                limit.push(-1);
                he_limit.push(-1);
            } else {
                var supplied_asset_in_dollars: int = mulDivFloor(
                    present_value_supply_calc(asset_s_rate, asset_value_principal),
                    price,
                    fast_dec_pow(decimals),
                );

                limit.push(
                    mulDivFloor(
                        supplied_asset_in_dollars,
                        collateral_factor,
                        `constants::asset_coefficient_scale`,
                    ),
                );
                he_limit.push(
                    mulDivFloor(
                        supplied_asset_in_dollars,
                        he_collateral_factor,
                        `constants::asset_coefficient_scale`,
                    ),
                );
            }
        }

        (asset_id, asset_value_principal_packed, flag) = `is_principals:get_next`(
            user_principals,
            asset_id,
        );
    }

    var (borrow_limit: int, he_cat: int) = calculate_borrow_limit(he_cats, limit, he_limit);

    return (borrow_limit - borrow_amount, (-1), he_cat);
}

fun is_borrow_collateralized(
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    user_principals: dict,
    prices_packed: dict,
): (int, int) {
    if ((check_not_in_debt_at_all(user_principals)) != 0) {
        return ((-1), (-1));
    }

    var (avail: int, enough_price_data: int, _) = (get_available_to_borrow(
        asset_config_collection,
        asset_dynamics_collection,
        user_principals,
        prices_packed,
    ));

    return ((avail >= 0) as int, enough_price_data);
}

fun get_account_asset_balance(
    asset_id: int,
    s_rate: int,
    b_rate: int,
    user_principals: dict,
): int {
    var asset_value_principal: int = get_principal(user_principals, asset_id);
    return present_value(s_rate, b_rate, asset_value_principal);
}

fun get_agregated_balances(
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    user_principals: dict,
    prices_packed: dict,
): (int, int, int) {
    var user_total_supply: int = 0;
    var user_total_borrow: int = 0;

    var (asset_id: int, asset_value_principal_packed: slice, flag: int) = `is_principals:get_min`(
        user_principals,
    );
    while (flag != 0) {
        var asset_value_principal: int = `packed_principal:unpack`(asset_value_principal_packed);

        if (asset_value_principal != 0) {
            var price: int = `is_prices_packed:get`(prices_packed, asset_id);

            if (price == -1) {
                return (0, 0, 0);
            }

            var (
                asset_s_rate,
                asset_b_rate,
                total_supply_principal,
                total_borrow_principal,
                last_accrual,
                token_balance,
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
            ) = `asset_config_collection:get_unpacked`(asset_config_collection, asset_id);

            if (asset_value_principal < 0) {
                user_total_borrow += mulDivCeil(
                    present_value_borrow_calc(asset_b_rate, -asset_value_principal),
                    price,
                    fast_dec_pow(decimals),
                );
            } else {
                user_total_supply += mulDivFloor(
                    present_value_supply_calc(asset_s_rate, asset_value_principal),
                    price,
                    fast_dec_pow(decimals),
                );
            }
        }
        (asset_id, asset_value_principal_packed, flag) = `is_principals:get_next`(
            user_principals,
            asset_id,
        );
    }
    return (user_total_supply, user_total_borrow, (-1));
}

fun calculate_maximum_withdraw_amount(
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    user_principals: dict,
    prices_packed: dict,
    asset_id: int,
    old_principal: int,
): (int, int) {
    var withdraw_amount_max: int = 0;
    var (
        _,
        decimals: int,
        collateral_factor: int,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        dust: int,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        he_category: int,
        he_collateral_factor: int,
        _,
    ) = `asset_config_collection:get_unpacked`(asset_config_collection, asset_id);

    if (old_principal > dust) {
        var (
            asset_s_rate,
            asset_b_rate,
            _,
            _,
            _,
            _,
            _,
            _,
            _,
        ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, asset_id);
        var old_present_value: int = present_value(asset_s_rate, asset_b_rate, old_principal);

        if ((check_not_in_debt_at_all(user_principals)) != 0) {
            withdraw_amount_max = old_present_value;
        } else {
            var price: int = `is_prices_packed:get`(prices_packed, asset_id);

            if (price == -1) {
                return (0, 0);
            }

            var max_amount_to_reclaim: int = 0;
            if (collateral_factor == 0) {
                max_amount_to_reclaim = old_present_value;
            } else if (price > 0) {
                var (borrowable: int, prices_ok: int, he_cat: int) = get_available_to_borrow(
                    asset_config_collection,
                    asset_dynamics_collection,
                    user_principals,
                    prices_packed,
                );
                if (prices_ok == 0) {
                    return (0, 0);
                }

                if ((he_cat > 0) & (he_category == he_cat)) {
                    collateral_factor = he_collateral_factor;
                }

                max_amount_to_reclaim = max(
                    0,
                    mulDivFloor(
                        mulDivFloor(
                            borrowable,
                            `constants::asset_coefficient_scale`,
                            collateral_factor,
                        ),
                        fast_dec_pow(decimals),
                        price,
                    ) -
                        present_value_supply_calc(asset_s_rate, dust) / 2,
                );
            }

            withdraw_amount_max = min(
                max_amount_to_reclaim,
                old_present_value,
            );
        }
    } else {
        var price: int = `is_prices_packed:get`(prices_packed, asset_id);

        if (price == -1) {
            return (0, 0);
        }

        var enough_price_data: int;
        (withdraw_amount_max, enough_price_data, _) = get_available_to_borrow(
            asset_config_collection,
            asset_dynamics_collection,
            user_principals,
            prices_packed,
        );

        if (enough_price_data == 0) {
            return (0, 0);
        }

        withdraw_amount_max = withdraw_amount_max.scaled(
            fast_dec_pow(decimals),
            price,
        );
    }
    return (withdraw_amount_max, (-1));
}

fun accrue_user_indexes(
    base_tracking_index: int,
    base_tracking_accrued: int,
    tracking_supply_index: int,
    tracking_borrow_index: int,
    old_principal: int,
    new_principal: int,
): (int, int) {
    if (old_principal >= 0) {
        var index_delta: int = tracking_supply_index - base_tracking_index;
        base_tracking_accrued += mulDivFloor(
            old_principal,
            index_delta,
            `constants::tracking_index_scale`,
        );
    } else {
        var index_delta: int = tracking_borrow_index - base_tracking_index;
        base_tracking_accrued += mulDivFloor(
            -old_principal,
            index_delta,
            `constants::tracking_index_scale`,
        );
    }

    if (new_principal >= 0) {
        base_tracking_index = tracking_supply_index;
    } else {
        base_tracking_index = tracking_borrow_index;
    }
    return (base_tracking_index, base_tracking_accrued);
}

fun get_last_mc_block_seqno(): int {
    var prev_mc_blocks: tuple = get_prev_mc_blocks();

    var last_mc_block: tuple = prev_mc_blocks.get(0) as tuple;

    return last_mc_block.get(2) as int;
}
