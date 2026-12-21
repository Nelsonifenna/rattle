import "../constants/constants"

import "../constants/fees"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../data/basic-types"

import "../logic/tx-utils"
import "../logic/user-utils"
import "../logic/utils"

import "../messages/supply-message"
import "../storage/user-storage"

fun supply_user_process(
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
        asset_id: int,
        supply_amount_current: int,
        s_rate: int,
        b_rate: int,
        dust: int,
        max_token_amount: int,
        total_supply: int,
        total_borrow: int,
        tracking_supply_index: int,
        tracking_borrow_index: int,
        custom_response_payload: dict,
        subaccount_id: int,
        return_repay_remainings_flag: int,
        custom_payload_recipient: slice?,
        custom_payload_saturation_flag: int,
        initial_sender: slice,
    ) = parse_supply_user_message(in_msg_body);

    if (state != `user_state::free`) {
        reserve_and_send_rest(
            `fee::min_tons_for_storage`,
            master_address,
            pack_supply_fail_message(
                query_id,
                owner_address,
                asset_id,
                supply_amount_current,
                custom_response_payload,
                subaccount_id,
                return_repay_remainings_flag,
                initial_sender,
            ),
        );
        return;
    }

    var (
        old_principal: int,
        origination_fee_taken: int,
        amount_borrowed_without_fee: int,
        last_borrow_mc_block_seqno: int,
    ) = get_borrow_position_if_exist(user_principals, asset_id);

    var origination_fee_recovered: int = 0;
    if (origination_fee_taken > 0) {
        if (
            (get_last_mc_block_seqno() - last_borrow_mc_block_seqno) <
            `constants::origination_fee_revert_mc_seqno_ttl`
        ) {
            origination_fee_recovered = mulDivFloor(
                origination_fee_taken,
                min(
                    mulDivFloor(
                        supply_amount_current,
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

    present += (supply_amount_current + origination_fee_recovered);
    var new_principal: int = principal_value(s_rate, b_rate, present);

    if ((new_principal < dust) & (new_principal > 0)) {
        new_principal = 0;
    }

    var (repay_amount_principal: int, supply_amount_principal: int) = around_zero_split(
        old_principal,
        new_principal,
    );

    if (
        (return_repay_remainings_flag != 0) & (repay_amount_principal > 0) &
        (supply_amount_principal > 0)
    ) {
        total_supply += 0;
        total_borrow -= repay_amount_principal;
        new_principal = 0;
    } else {
        total_supply += supply_amount_principal;
        total_borrow -= repay_amount_principal;

        if (
            ((total_supply > max_token_amount) & (max_token_amount != 0) &
                (supply_amount_principal > 0)) |
            (total_borrow < 0)
        ) {
            reserve_and_send_rest(
                `fee::min_tons_for_storage`,
                master_address,
                pack_supply_fail_message(
                    query_id,
                    owner_address,
                    asset_id,
                    supply_amount_current,
                    custom_response_payload,
                    subaccount_id,
                    return_repay_remainings_flag,
                    initial_sender,
                ),
            );
            return;
        }
    }

    user_principals.set_principal(asset_id, new_principal);

    var (base_tracking_index: int, base_tracking_accrued: int) = get_reward(user_rewards, asset_id);
    (base_tracking_index, base_tracking_accrued) = accrue_user_indexes(
        base_tracking_index,
        base_tracking_accrued,
        tracking_supply_index,
        tracking_borrow_index,
        old_principal,
        new_principal,
    );
    user_rewards.set_reward(asset_id, base_tracking_index, base_tracking_accrued);

    if (custom_payload_saturation_flag != 0) {
        custom_response_payload = beginCell()
            .storeRef(custom_response_payload!)
            .storeRef(
                beginCell()
                    .storeDict(user_principals)
                    .storeDict(user_rewards)
                    .storeSlice(owner_address)
                    .store_asset_id(asset_id)
                    .store_amount(supply_amount_current + origination_fee_recovered)
                    .endCell(),
            )
            .endCell();
    }

    reserve_and_send_rest(
        `fee::min_tons_for_storage`,
        master_address,
        pack_supply_success_message(
            query_id,
            owner_address,
            asset_id,
            supply_amount_current,
            new_principal,
            repay_amount_principal,
            supply_amount_principal,
            custom_response_payload,
            subaccount_id,
            return_repay_remainings_flag,
            custom_payload_recipient,
            custom_payload_saturation_flag,
        ),
    );

    `user::storage::save`(
        code_version,
        master_address,
        owner_address,
        user_principals,
        state,
        user_rewards,
        backup_cell_1,
        backup_cell_2,
    );
    return;
}

fun supply_user_handle_exception(
    in_msg_body: slice,
    master_address: slice,
    owner_address: slice,
    query_id: int,
) {
    var (
        asset_id: int,
        supply_amount_current: int,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        custom_response_payload: dict,
        subaccount_id: int,
        return_repay_remainings_flag: int,
        custom_payload_recipient: slice?,
        custom_payload_saturation_flag: int,
        initial_sender: slice,
    ) = parse_supply_user_message(in_msg_body);

    reserve_and_send_rest(
        `fee::min_tons_for_storage`,
        master_address,
        pack_supply_fail_message(
            query_id,
            owner_address,
            asset_id,
            supply_amount_current,
            custom_response_payload,
            subaccount_id,
            return_repay_remainings_flag,
            initial_sender,
        ),
    );
}
