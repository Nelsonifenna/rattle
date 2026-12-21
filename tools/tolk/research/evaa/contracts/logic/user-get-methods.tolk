import "@stdlib/tvm-dicts"
import "master-utils"
import "user-utils"
import "utils"

import "../data/asset-dynamics-packer"

// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"

import "../storage/user-storage"

get fun getAccountAssetBalance(asset_id: int, s_rate: int, b_rate: int): int {
    var user_principals: dict = `user::storage::load_principals`();
    var res: int = get_account_asset_balance(asset_id, s_rate, b_rate, user_principals);
    return res;
}

get fun getAccountBalances(asset_dynamics_collection: dict): dict {
    var user_principals: dict = `user::storage::load_principals`();
    var (asset_id: int, asset_value_principal_packed: slice, flag: int) = `is_principals:get_min`(
        user_principals,
    );
    var account_balances: dict = createEmptyDict();
    while (flag != 0) {
        var asset_value_principal: int = `packed_principal:unpack`(asset_value_principal_packed);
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
        var balance: int = present_value(asset_s_rate, asset_b_rate, asset_value_principal);
        account_balances.evaaSet(
            256,
            asset_id,
            beginCell().storeInt(balance, 65).endCell()!.beginParse(),
        );
        (asset_id, asset_value_principal_packed, flag) = `is_principals:get_next`(
            user_principals,
            asset_id,
        );
    }
    return (account_balances);
}

get fun getAccountHealth(
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    prices_packed: dict,
): int {
    var user_principals: dict = `user::storage::load_principals`();
    var (result: int, _) = account_health_calc(
        asset_config_collection,
        asset_dynamics_collection,
        user_principals,
        prices_packed,
    );
    return result;
}

get fun getAvailableToBorrow(
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    prices_packed: dict,
): int {
    var user_principals: dict = `user::storage::load_principals`();
    var (result: int, _, _) = get_available_to_borrow(
        asset_config_collection,
        asset_dynamics_collection,
        user_principals,
        prices_packed,
    );
    return result;
}

get fun getIsLiquidable(
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    prices_packed: dict,
): int {
    var user_principals: dict = `user::storage::load_principals`();
    var (result: int, _, _, _) = is_liquidatable(
        asset_config_collection,
        asset_dynamics_collection,
        user_principals,
        prices_packed,
    );
    return result;
}

get fun getAggregatedBalances(
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    prices_packed: dict,
): (int, int) {
    var user_principals: dict = `user::storage::load_principals`();
    var (res1: int, res2: int, _) = get_agregated_balances(
        asset_config_collection,
        asset_dynamics_collection,
        user_principals,
        prices_packed,
    );
    return (res1, res2);
}

get fun codeVersion(): int {
    var (
        code_version: int,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
    ) = `user::storage::load`();
    return code_version;
}

get fun isUserSc(): int {
    return (-1);
}

get fun get_asset_principal(asset_id: int): int {
    var user_principals: dict = `user::storage::load_principals`();
    return get_principal(user_principals, asset_id);
}

get fun getPrincipals(): dict {
    var user_principals: dict = `user::storage::load_principals`();
    return user_principals;
}

get fun getRewards(): dict {
    var (
        _,
        _,
        _,
        _,
        _,
        user_rewards: dict,
        _,
        _,
    ) = `user::storage::load`();
    return user_rewards;
}

get fun getAllUserScData(): (
    int,
    slice,
    slice,
    dict,
    int,
    dict,
    dict,
    dict,
) {
    return `user::storage::load`();
}

get fun get_maximum_withdraw_amount(
    asset_id: int,
    prices_packed: dict,
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
): int {
    var user_principals: dict = `user::storage::load_principals`();
    var old_principal: int = get_principal(user_principals, asset_id);
    var (result: int, _) = calculate_maximum_withdraw_amount(
        asset_config_collection,
        asset_dynamics_collection,
        user_principals,
        prices_packed,
        asset_id,
        old_principal,
    );
    return result;
}
