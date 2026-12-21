import "../constants/constants"
import "../constants/errors"

import "../data/asset-config-packer"
import "../data/prices-packed"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"

import "../external/openlib"

fun present_value_supply_calc(index: int, principal_value: int): int {
    return mulDivFloor(principal_value, index, `constants::factor_scale`);
}

fun present_value_borrow_calc(index: int, principal_value: int): int {
    return sign(principal_value) *
        mulDivCeil(abs(principal_value), index, `constants::factor_scale`);
}

fun principal_value_supply_calc(s_rate: int, present_value: int): int {
    return s_rate > 0 ? mulDivFloor(present_value, `constants::factor_scale`, s_rate) : 0;
}

fun principal_value_borrow_calc(b_rate: int, present_value: int): int {
    return b_rate > 0 ? mulDivFloor(present_value, `constants::factor_scale`, b_rate) : 0;
}

fun present_value(s_rate: int, b_rate: int, principal_value: int): int {
    if (principal_value >= 0) {
        return present_value_supply_calc(s_rate, principal_value);
    } else {
        return present_value_borrow_calc(b_rate, principal_value);
    }
}

fun principal_value(s_rate: int, b_rate: int, present_value: int): int {
    if (present_value >= 0) {
        return principal_value_supply_calc(s_rate, present_value);
    } else {
        return principal_value_borrow_calc(b_rate, present_value);
    }
}

fun around_zero_split(lower: int, upper: int): (int, int) {
    var below: int = 0;
    var above: int = 0;

    assert (!(lower > upper)) throw ERROR_AROUND_ZERO_SPLIT_MESSED_UP;

    if (lower < 0) {
        if (upper <= 0) {
            below = upper - lower;
        } else {
            below = -lower;
            above = upper;
        }
    } else {
        above = upper - lower;
    }
    return (below, above);
}

fun get_collateral_quote(
    asset_config_collection: dict,
    borrow_asset_id: int,
    borrow_liquidate_amount: int,
    collateral_asset_id: int,
    prices_packed: dict,
): (int, int) {
    var collateral_price: int = `is_prices_packed:get`(prices_packed, collateral_asset_id);
    if (collateral_price == -1) {
        return (-1, 0);
    }
    var (
        _,
        collateral_decimals: int,
        _,
        _,
        liquidation_bonus: int,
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
    ) = `asset_config_collection:get_unpacked`(asset_config_collection, collateral_asset_id);

    var borrow_price: int = `is_prices_packed:get`(prices_packed, borrow_asset_id);
    if (borrow_price == -1) {
        return (-1, 0);
    }
    var borrow_decimals: int = `asset_config_collection:decimals`(
        asset_config_collection,
        borrow_asset_id,
    );

    if (collateral_price == 0) {
        return (-1, (-1));
    }

    return (
        mulDivFloor(
            borrow_price * borrow_liquidate_amount * fast_dec_pow(collateral_decimals),
            liquidation_bonus,
            `constants::asset_coefficient_scale`,
        ) /
            collateral_price /
            fast_dec_pow(borrow_decimals),
        (-1),
    );
}

fun is_valid_address(slice: slice): int {
    if (`is_ext::addr_std_any_wc`(slice) == 0) {
        return 0;
    }
    return `is_ext::is_on_same_workchain`(slice);
}

fun is_valid_custom_response_payload(custom_response_payload: dict): int {
    var (_, _, _, is_f: bool) = custom_response_payload!.calculateSize(
        `constants::custom_response_payload_max_cells`,
    );
    return is_f as int;
}

fun is_equal_msg_addr(addr1: slice, addr2: slice): int {
    var (wc1, hash1) = addr1.parseStdAddress();
    var (wc2, hash2) = addr2.parseStdAddress();
    return ((wc1 == wc2) & (hash1 == hash2)) as int;
}
