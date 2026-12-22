import "../constants/constants"

import "../constants/fees"
import "../data/asset-config-packer"

import "../data/asset-dynamics-packer"

// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../data/basic-types"

import "../data/prices-packed"

import "../external/constants"

import "../logic/tx-utils"
import "../logic/user-utils"
import "../logic/utils"

import "../messages/liquidate-message"
import "../storage/user-storage"

fun liquidate_success_process(
    sender_address: slice,
    in_msg_body_original: slice,
    my_balance: int,
    msg_value: int,
    in_msg_full: dict,
    in_msg_body: slice,
    code_version: int,
    master_address: slice,
    owner_address: slice,
    user_principals: dict,
    state: int,
    user_rewards: dict,
    backup_cell_1: dict,
    backup_cell_2: dict,
    op: int,
    query_id: int,
) {
    var (
        transferred_asset_id: int,
        delta_loan_principal: int,
        loan_tracking_supply_index: int,
        loan_tracking_borrow_index: int,
        collateral_asset_id: int,
        delta_collateral_principal: int,
        collateral_tracking_supply_index: int,
        collateral_tracking_borrow_index: int,
        subaccount_id: int,
    ) = parse_liquidate_success_message(in_msg_body);

    {
        var new_principal: int = get_principal(user_principals, collateral_asset_id);
        var old_principal: int = new_principal + delta_collateral_principal;

        var (base_tracking_index: int, base_tracking_accrued: int) = get_reward(
            user_rewards,
            collateral_asset_id,
        );

        (base_tracking_index, base_tracking_accrued) = accrue_user_indexes(
            base_tracking_index,
            base_tracking_accrued,
            collateral_tracking_supply_index,
            collateral_tracking_borrow_index,
            old_principal,
            new_principal,
        );

        user_rewards.set_reward(collateral_asset_id, base_tracking_index, base_tracking_accrued);
    }

    {
        var new_principal: int = get_principal(user_principals, transferred_asset_id);
        var old_principal: int = new_principal + delta_loan_principal;

        var (base_tracking_index: int, base_tracking_accrued: int) = get_reward(
            user_rewards,
            transferred_asset_id,
        );

        (base_tracking_index, base_tracking_accrued) = accrue_user_indexes(
            base_tracking_index,
            base_tracking_accrued,
            loan_tracking_supply_index,
            loan_tracking_borrow_index,
            old_principal,
            new_principal,
        );

        user_rewards.set_reward(transferred_asset_id, base_tracking_index, base_tracking_accrued);
    }

    try_reserve_and_send_rest(
        `fee::min_tons_for_storage`,
        owner_address,
        pack_liquidate_excess_message(),
    );

    `user::storage::save`(
        code_version,
        master_address,
        owner_address,
        user_principals,
        state - 1,
        user_rewards,
        backup_cell_1,
        backup_cell_2,
    );
    return;
}

fun liquidate_success_handle_exception(
    code_version: int,
    master_address: slice,
    owner_address: slice,
    user_principals: dict,
    state: int,
    user_rewards: dict,
    backup_cell_1: dict,
    backup_cell_2: dict,
    query_id: int,
) {
    `user::storage::save`(
        code_version,
        master_address,
        owner_address,
        user_principals,
        state - 1,
        user_rewards,
        backup_cell_1,
        backup_cell_2,
    );
    return;
}

fun liquidate_fail_process(
    sender_address: slice,
    in_msg_body_original: slice,
    my_balance: int,
    msg_value: int,
    in_msg_full: dict,
    in_msg_body: slice,
    code_version: int,
    master_address: slice,
    owner_address: slice,
    user_principals: dict,
    state: int,
    user_rewards: dict,
    backup_cell_1: dict,
    backup_cell_2: dict,
    op: int,
    query_id: int,
) {
    var (
        transferred_asset_id: int,
        delta_loan_principal: int,
        collateral_asset_id: int,
        delta_collateral_principal: int,
        subaccount_id: int,
    ) = parse_liquidate_fail_message(in_msg_body);

    var optimistic_collateral_principal: int = get_principal(user_principals, collateral_asset_id);
    var reverted_collateral_principal: int = optimistic_collateral_principal +
        delta_collateral_principal;
    user_principals.set_principal(collateral_asset_id, reverted_collateral_principal);

    var optimistic_loan_principal: int = get_principal(user_principals, transferred_asset_id);
    var reverted_loan_principal: int = optimistic_loan_principal + delta_loan_principal;
    user_principals.set_principal(transferred_asset_id, reverted_loan_principal);

    `user::storage::save`(
        code_version,
        master_address,
        owner_address,
        user_principals,
        state - 1,
        user_rewards,
        backup_cell_1,
        backup_cell_2,
    );
    return;
}

fun liquidate_user_process(
    sender_address: slice,
    in_msg_body_original: slice,
    my_balance: int,
    msg_value: int,
    in_msg_full: dict,
    in_msg_body: slice,
    code_version: int,
    master_address: slice,
    owner_address: slice,
    user_principals: dict,
    state: int,
    user_rewards: dict,
    backup_cell_1: dict,
    backup_cell_2: dict,
    op: int,
    query_id: int,
) {
    var (
        asset_config_collection: dict,
        asset_dynamics_collection: dict,
        prices_packed: dict,
        collateral_asset_id: int,
        min_collateral_amount: int,
        liquidator_address: slice,
        transferred_asset_id: int,
        transferred_amount: int,
        custom_response_payload: dict,
        subaccount_id: int,
        custom_payload_recipient: slice?,
        custom_payload_saturation_flag: int,
    ) = parse_liquidate_user_message(in_msg_body);

    if (state < 0) {
        reserve_and_send_rest(
            `fee::min_tons_for_storage`,
            master_address,
            pack_liquidate_unsatisfied_message(
                query_id,
                owner_address,
                liquidator_address,
                transferred_asset_id,
                transferred_amount,
                collateral_asset_id,
                min_collateral_amount,
                custom_response_payload,
                subaccount_id,
                build_user_withdraw_in_progress_error(query_id),
            ),
        );
        return;
    }

    var (
        liquidatable: int,
        enough_price_data: int,
        supply_amount: int,
        borrow_amount: int,
    ) = is_liquidatable(
        asset_config_collection,
        asset_dynamics_collection,
        user_principals,
        prices_packed,
    );
    if (liquidatable == 0) {
        var message: builder = enough_price_data != 0
            ? build_not_liquidatable_error(query_id)
            : build_liquidation_prices_missing(query_id);
        reserve_and_send_rest(
            `fee::min_tons_for_storage`,
            master_address,
            pack_liquidate_unsatisfied_message(
                query_id,
                owner_address,
                liquidator_address,
                transferred_asset_id,
                transferred_amount,
                collateral_asset_id,
                min_collateral_amount,
                custom_response_payload,
                subaccount_id,
                message,
            ),
        );
        return;
    }

    var (
        loan_s_rate: int,
        loan_b_rate: int,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
    ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, transferred_asset_id);
    var loan_principal: int = get_principal(user_principals, transferred_asset_id);
    var loan_present: int = -present_value(loan_s_rate, loan_b_rate, loan_principal);

    var (
        _,
        _,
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
        liquidation_reserve_factor: int,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
    ) = `asset_config_collection:get_unpacked`(asset_config_collection, collateral_asset_id);

    var transferred_amount_minus_reserve: int = mulDivFloor(
        transferred_amount,
        (`constants::reserve_liquidation_scale` - liquidation_reserve_factor),
        `constants::reserve_liquidation_scale`,
    );

    var liquidatable_amount: int = min(transferred_amount_minus_reserve, loan_present);

    var collateral_amount: int;
    (collateral_amount, enough_price_data) = get_collateral_quote(
        asset_config_collection,
        transferred_asset_id,
        liquidatable_amount,
        collateral_asset_id,
        prices_packed,
    );

    if (collateral_amount < min_collateral_amount) {
        var message: builder = enough_price_data != 0
            ? build_min_collateral_not_satisfied_error(query_id, collateral_amount)
            : build_liquidation_prices_missing(query_id);
        reserve_and_send_rest(
            `fee::min_tons_for_storage`,
            master_address,
            pack_liquidate_unsatisfied_message(
                query_id,
                owner_address,
                liquidator_address,
                transferred_asset_id,
                transferred_amount,
                collateral_asset_id,
                min_collateral_amount,
                custom_response_payload,
                subaccount_id,
                message,
            ),
        );
        return;
    }

    var (
        collateral_s_rate: int,
        collateral_b_rate: int,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
    ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, collateral_asset_id);
    var collateral_principal: int = get_principal(user_principals, collateral_asset_id);
    var collateral_present: int = present_value(
        collateral_s_rate,
        collateral_b_rate,
        collateral_principal,
    );

    if (collateral_present < min_collateral_amount) {
        reserve_and_send_rest(
            `fee::min_tons_for_storage`,
            master_address,
            pack_liquidate_unsatisfied_message(
                query_id,
                owner_address,
                liquidator_address,
                transferred_asset_id,
                transferred_amount,
                collateral_asset_id,
                min_collateral_amount,
                custom_response_payload,
                subaccount_id,
                build_user_not_enough_collateral_error(query_id, collateral_present),
            ),
        );
        return;
    }

    var collateral_reward: int = min(
        collateral_amount,
        collateral_present,
    );

    var isBadDebt: int = borrow_amount != 0
        ? ((supply_amount * `constants::asset_coefficient_scale` / borrow_amount) <
            liquidation_bonus) as int
        : 0;

    if (isBadDebt == 0) {
        var max_not_too_much: int = mulDivFloor(collateral_present, 1, 3);
        {
            var collateral_decimals: int = `asset_config_collection:decimals`(
                asset_config_collection,
                collateral_asset_id,
            );

            var collateral_price: int = `prices_packed:get`(prices_packed, collateral_asset_id);

            var usd_allowed_liquidation: int = 200;

            var max_not_too_much_fixed: int = collateral_price != 0
                ? usd_allowed_liquidation * `constants::price_scale` *
                    fast_dec_pow(collateral_decimals) /
                    collateral_price
                : max_not_too_much;
            if (max_not_too_much_fixed > max_not_too_much) {
                max_not_too_much = max_not_too_much_fixed;
            }
        }

        if (max_not_too_much < min_collateral_amount) {
            reserve_and_send_rest(
                `fee::min_tons_for_storage`,
                master_address,
                pack_liquidate_unsatisfied_message(
                    query_id,
                    owner_address,
                    liquidator_address,
                    transferred_asset_id,
                    transferred_amount,
                    collateral_asset_id,
                    min_collateral_amount,
                    custom_response_payload,
                    subaccount_id,
                    build_user_liquidating_too_much_error(query_id, max_not_too_much),
                ),
            );
            return;
        }

        collateral_reward = min(
            collateral_reward,
            max_not_too_much,
        );
    }

    collateral_present -= collateral_reward;
    loan_present -= liquidatable_amount;
    var new_loan_principal: int = principal_value(loan_s_rate, loan_b_rate, -loan_present);
    var new_collateral_principal: int = principal_value(
        collateral_s_rate,
        collateral_b_rate,
        collateral_present,
    );
    var delta_loan_principal: int = loan_principal - new_loan_principal;
    var delta_collateral_principal: int = collateral_principal - new_collateral_principal;
    var protocol_gift: int = transferred_amount - liquidatable_amount;

    user_principals.set_principal(collateral_asset_id, new_collateral_principal);
    user_principals.set_principal(transferred_asset_id, new_loan_principal);

    if (custom_payload_saturation_flag != 0) {
        custom_response_payload = beginCell()
            .storeRef(custom_response_payload!)
            .storeRef(
                beginCell()
                    .storeDict(user_principals)
                    .storeSlice(owner_address)
                    .store_asset_id(transferred_asset_id)
                    .store_amount(transferred_amount)
                    .endCell(),
            )
            .endCell();
    }

    reserve_and_send_rest(
        `fee::min_tons_for_storage`,
        master_address,
        pack_liquidate_satisfied_message(
            query_id,
            owner_address,
            liquidator_address,
            transferred_asset_id,
            delta_loan_principal,
            liquidatable_amount,
            protocol_gift,
            new_loan_principal,
            collateral_asset_id,
            delta_collateral_principal,
            collateral_reward,
            min_collateral_amount,
            new_collateral_principal,
            custom_response_payload,
            subaccount_id,
            custom_payload_recipient,
            custom_payload_saturation_flag,
        ),
    );

    `user::storage::save`(
        code_version,
        master_address,
        owner_address,
        user_principals,
        state + 1,
        user_rewards,
        backup_cell_1,
        backup_cell_2,
    );

    return;
}

fun liquidate_user_handle_exception(
    in_msg_body: slice,
    master_address: slice,
    owner_address: slice,
    query_id: int,
) {
    var (
        _,
        _,
        _,
        collateral_asset_id: int,
        min_collateral_amount: int,
        liquidator_address: slice,
        transferred_asset_id: int,
        transferred_amount: int,
        custom_response_payload: dict,
        subaccount_id: int,
        custom_payload_recipient: slice?,
        custom_payload_saturation_flag: int,
    ) = parse_liquidate_user_message(in_msg_body);

    reserve_and_send_rest(
        `fee::min_tons_for_storage`,
        master_address,
        pack_liquidate_unsatisfied_message(
            query_id,
            owner_address,
            liquidator_address,
            transferred_asset_id,
            transferred_amount,
            collateral_asset_id,
            min_collateral_amount,
            custom_response_payload,
            subaccount_id,
            build_execution_crashed_error(query_id),
        ),
    );
}
