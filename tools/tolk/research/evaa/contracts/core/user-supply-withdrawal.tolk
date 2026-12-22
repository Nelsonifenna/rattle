import "../constants/constants"

import "../constants/fees"
import "../constants/op-codes"

import "../data/asset-config-packer"

import "../data/asset-dynamics-packer"

// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../data/basic-types"

import "../external/constants"

import "../logic/tx-utils"
import "../logic/user-utils"
import "../logic/utils"

import "../messages/supply-withdraw-message"
import "../storage/user-storage"

fun supply_withdraw_user_process(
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
        supply_amount: int,
        supply_asset_id: int,
        withdraw_amount: int,
        withdraw_asset_id: int,
        recipient_address_of_withdraw: slice,
        prices_packed: dict,
        asset_config_collection: dict,
        asset_dynamics_collection: dict,
        ton_amount_for_repay_remainings: int,
        custom_response_payload: dict,
        subaccount_id: int,
        return_repay_remainings_flag: int,
        custom_payload_saturation_flag: int,
    ) = parse_supply_withdraw_user_message(in_msg_body);

    if (state != `user_state::free`) {
        reserve_and_send_rest(
            `fee::min_tons_for_storage`,
            master_address,
            pack_supply_withdraw_unsatisfied_message(
                query_id,
                owner_address,
                supply_asset_id,
                supply_amount,
                ton_amount_for_repay_remainings,
                custom_response_payload,
                subaccount_id,
            ),
        );
        return;
    }

    var supply_new_principal: int = 0;
    var repay_amount_principal: int = 0;
    var supply_amount_principal: int = 0;
    var origination_fee_recovered: int = 0;
    if (supply_amount != 0) {
        var (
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
            dust: int,
            max_token_amount: int,
            _,
            _,
            _,
            _,
            _,
            _,
            _,
            _,
            _,
        ) = `asset_config_collection:get_unpacked`(asset_config_collection, supply_asset_id);

        var (
            s_rate: int,
            b_rate: int,
            total_supply_principal: int,
            total_borrow_principal: int,
            last_accrual: int,
            token_balance: int,
            tracking_supply_index: int,
            tracking_borrow_index: int,
            awaited_supply: int,
        ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, supply_asset_id);

        var (
            old_principal: int,
            origination_fee_taken: int,
            amount_borrowed_without_fee: int,
            last_borrow_mc_block_seqno: int,
        ) = get_borrow_position_if_exist(user_principals, supply_asset_id);

        if (origination_fee_taken > 0) {
            if (
                (get_last_mc_block_seqno() - last_borrow_mc_block_seqno) <
                `constants::origination_fee_revert_mc_seqno_ttl`
            ) {
                origination_fee_recovered = mulDivFloor(
                    origination_fee_taken,
                    min(
                        mulDivFloor(
                            supply_amount,
                            `constants::origination_fee_scale`,
                            amount_borrowed_without_fee,
                        ),
                        `constants::origination_fee_scale`,
                    ),
                    `constants::origination_fee_scale`,
                );
            }
        }

        var present: int = present_value(s_rate, b_rate, old_principal);
        present += (supply_amount + origination_fee_recovered);

        supply_new_principal = principal_value(s_rate, b_rate, present);

        if ((supply_new_principal < dust) & (supply_new_principal > 0)) {
            supply_new_principal = 0;
        }

        (repay_amount_principal, supply_amount_principal) = around_zero_split(
            old_principal,
            supply_new_principal,
        );

        if (
            (return_repay_remainings_flag != 0) & (repay_amount_principal > 0) &
            (supply_amount_principal > 0)
        ) {
            supply_new_principal = 0;
        }
        user_principals.set_principal(supply_asset_id, supply_new_principal);
    }

    var withdraw_new_principal: int = 0;
    var borrow_amount_principal: int = 0;
    var reclaim_amount_principal: int = 0;
    {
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
            _,
            _,
            _,
            _,
            _,
            _,
            _,
            _,
            _,
        ) = `asset_config_collection:get_unpacked`(asset_config_collection, withdraw_asset_id);

        var (
            s_rate: int,
            b_rate: int,
            total_supply_principal: int,
            total_borrow_principal: int,
            last_accrual: int,
            token_balance: int,
            tracking_supply_index: int,
            tracking_borrow_index: int,
            awaited_supply: int,
        ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, withdraw_asset_id);

        var is_full_withdrawal: int = (withdraw_amount == `constants::max_uint64`) as int;
        var old_principal: int = get_principal(user_principals, withdraw_asset_id);
        if (is_full_withdrawal != 0) {
            var enough_price_data: int;
            (withdraw_amount, enough_price_data) = calculate_maximum_withdraw_amount(
                asset_config_collection,
                asset_dynamics_collection,
                user_principals,
                prices_packed,
                withdraw_asset_id,
                old_principal,
            );
            if (((~enough_price_data) != 0) | (withdraw_amount <= 0)) {
                try_reserve_and_send_rest(
                    `fee::min_tons_for_storage`,
                    master_address,
                    pack_supply_withdraw_unsatisfied_message(
                        query_id,
                        owner_address,
                        supply_asset_id,
                        supply_amount,
                        ton_amount_for_repay_remainings,
                        custom_response_payload,
                        subaccount_id,
                    ),
                );
                return;
            }
        }

        var present: int = present_value(s_rate, b_rate, old_principal);
        present -= withdraw_amount;
        withdraw_new_principal = principal_value(s_rate, b_rate, present);
        user_principals.set_principal(withdraw_asset_id, withdraw_new_principal);

        var (borrow_is_collateralized: int, enough_price_data: int) = is_borrow_collateralized(
            asset_config_collection,
            asset_dynamics_collection,
            user_principals,
            prices_packed,
        );
        if (borrow_is_collateralized != 0) {
            (borrow_amount_principal, reclaim_amount_principal) = around_zero_split(
                withdraw_new_principal,
                old_principal,
            );
            if (borrow_amount_principal > 0) {
                var amount_to_borrow_in_present: int = -present_value(
                    s_rate,
                    b_rate,
                    -borrow_amount_principal,
                );
                var origination_fee_taken: int = amount_to_borrow_in_present.scaled(
                    origination_fee,
                    `constants::origination_fee_scale`,
                );
                present -= origination_fee_taken;

                withdraw_new_principal = principal_value(s_rate, b_rate, present);

                (borrow_amount_principal, reclaim_amount_principal) = around_zero_split(
                    withdraw_new_principal,
                    old_principal,
                );

                user_principals.set_borrow_position(
                    withdraw_asset_id,
                    withdraw_new_principal,
                    origination_fee_taken,
                    amount_to_borrow_in_present,
                    get_last_mc_block_seqno(),
                );
            } else {
                user_principals.set_principal(withdraw_asset_id, withdraw_new_principal);
            }
        } else {
            try_reserve_and_send_rest(
                `fee::min_tons_for_storage`,
                master_address,
                pack_supply_withdraw_unsatisfied_message(
                    query_id,
                    owner_address,
                    supply_asset_id,
                    supply_amount,
                    ton_amount_for_repay_remainings,
                    custom_response_payload,
                    subaccount_id,
                ),
            );
            return;
        }
    }

    if (custom_payload_saturation_flag != 0) {
        custom_response_payload = beginCell()
            .storeRef(custom_response_payload!)
            .storeRef(
                beginCell()
                    .storeDict(user_principals)
                    .store_asset_id(supply_asset_id)
                    .store_amount(supply_amount + origination_fee_recovered)
                    .endCell(),
            )
            .endCell();
    }

    reserve_and_send_rest(
        `fee::min_tons_for_storage`,
        master_address,
        pack_supply_withdraw_satisfied_message(
            query_id,
            owner_address,
            supply_asset_id,
            supply_amount,
            supply_new_principal,
            repay_amount_principal,
            supply_amount_principal,
            withdraw_asset_id,
            withdraw_amount,
            recipient_address_of_withdraw,
            withdraw_new_principal,
            borrow_amount_principal,
            reclaim_amount_principal,
            ton_amount_for_repay_remainings,
            custom_response_payload,
            subaccount_id,
            return_repay_remainings_flag,
            custom_payload_saturation_flag,
        ),
    );

    `user::storage::save`(
        code_version,
        master_address,
        owner_address,
        user_principals,
        `user_state::doing_supply_withdraw`,
        user_rewards,
        backup_cell_1,
        backup_cell_2,
    );
    return;
}

fun supply_withdraw_fail_process(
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
        supply_asset_id: int,
        supply_principal_amount: int,
        withdraw_asset_id: int,
        withdraw_principal_amount: int,
        subaccount_id: int,
    ) = parse_supply_withdraw_fail_message(in_msg_body);

    if (supply_principal_amount != 0) {
        var new_supply_principal: int = get_principal(user_principals, supply_asset_id);
        var old_supply_principal: int = new_supply_principal - supply_principal_amount;
        user_principals.set_principal(supply_asset_id, old_supply_principal);
    }

    {
        var new_withdraw_principal: int = get_principal(user_principals, withdraw_asset_id);
        var old_withdraw_principal: int = new_withdraw_principal + withdraw_principal_amount;
        user_principals.set_principal(withdraw_asset_id, old_withdraw_principal);
    }

    try_reserve_and_send_rest(
        `fee::min_tons_for_storage`,
        owner_address,
        pack_supply_withdraw_excess_message(
            OP_SUPPLY_WITHDRAW_FAIL,
            query_id,
        ),
    );

    `user::storage::save`(
        code_version,
        master_address,
        owner_address,
        user_principals,
        `user_state::free`,
        user_rewards,
        backup_cell_1,
        backup_cell_2,
    );
    return;
}

fun supply_withdraw_success_process(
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
        supply_asset_id: int,
        supply_principal_amount: int,
        withdraw_asset_id: int,
        withdraw_principal_amount: int,
        asset_config_collection: dict,
        asset_dynamics_collection: dict,
        subaccount_id: int,
    ) = parse_supply_withdraw_success_message(in_msg_body);

    if (supply_principal_amount != 0) {
        var (
            _,
            _,
            _,
            _,
            _,
            _,
            tracking_supply_index: int,
            tracking_borrow_index: int,
            _,
        ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, supply_asset_id);
        var (base_tracking_index: int, base_tracking_accrued: int) = get_reward(
            user_rewards,
            supply_asset_id,
        );
        var new_principal: int = get_principal(user_principals, supply_asset_id);
        var old_principal: int = new_principal - supply_principal_amount;
        (base_tracking_index, base_tracking_accrued) = accrue_user_indexes(
            base_tracking_index,
            base_tracking_accrued,
            tracking_supply_index,
            tracking_borrow_index,
            old_principal,
            new_principal,
        );
        user_rewards.set_reward(supply_asset_id, base_tracking_index, base_tracking_accrued);
    }

    {
        var (
            _,
            _,
            _,
            _,
            _,
            _,
            tracking_supply_index: int,
            tracking_borrow_index: int,
            _,
        ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, withdraw_asset_id);
        var (base_tracking_index: int, base_tracking_accrued: int) = get_reward(
            user_rewards,
            withdraw_asset_id,
        );
        var new_principal: int = get_principal(user_principals, withdraw_asset_id);
        var old_principal: int = new_principal + withdraw_principal_amount;
        (base_tracking_index, base_tracking_accrued) = accrue_user_indexes(
            base_tracking_index,
            base_tracking_accrued,
            tracking_supply_index,
            tracking_borrow_index,
            old_principal,
            new_principal,
        );
        user_rewards.set_reward(withdraw_asset_id, base_tracking_index, base_tracking_accrued);
    }

    try_reserve_and_send_rest(
        `fee::min_tons_for_storage`,
        owner_address,
        pack_supply_withdraw_excess_message(
            OP_SUPPLY_WITHDRAW_SUCCESS,
            query_id,
        ),
    );

    `user::storage::save`(
        code_version,
        master_address,
        owner_address,
        user_principals,
        `user_state::free`,
        user_rewards,
        backup_cell_1,
        backup_cell_2,
    );
    return;
}

fun supply_withdraw_user_handle_exception(
    in_msg_body: slice,
    master_address: slice,
    owner_address: slice,
    query_id: int,
) {
    var (
        supply_amount: int,
        supply_asset_id: int,
        withdraw_amount: int,
        withdraw_asset_id: int,
        recipient_address_of_withdraw: slice,
        prices_packed: dict,
        asset_config_collection: dict,
        asset_dynamics_collection: dict,
        ton_amount_for_repay_remainings: int,
        custom_response_payload: dict,
        subaccount_id: int,
        return_repay_remainings_flag: int,
        custom_payload_saturation_flag: int,
    ) = parse_supply_withdraw_user_message(in_msg_body);
    reserve_and_send_rest(
        `fee::min_tons_for_storage`,
        master_address,
        pack_supply_withdraw_unsatisfied_message(
            query_id,
            owner_address,
            supply_asset_id,
            supply_amount,
            ton_amount_for_repay_remainings,
            custom_response_payload,
            subaccount_id,
        ),
    );
    return;
}

fun supply_withdraw_success_handle_exception(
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
    try_reserve_and_send_rest(
        `fee::min_tons_for_storage`,
        owner_address,
        pack_supply_withdraw_excess_message(
            OP_SUPPLY_WITHDRAW_SUCCESS,
            query_id,
        ),
    );

    `user::storage::save`(
        code_version,
        master_address,
        owner_address,
        user_principals,
        `user_state::free`,
        user_rewards,
        backup_cell_1,
        backup_cell_2,
    );
    return;
}
