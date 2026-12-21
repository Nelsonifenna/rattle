import "@stdlib/gas-payments"
import "../constants/constants"

import "../constants/errors"
import "../constants/fees"

import "../constants/op-codes"

// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../data/asset-config-packer"

import "../data/asset-dynamics-packer"

import "../data/basic-types"
import "../external/constants"

import "../external/ton"

import "../logic/addr-calc"
import "../logic/master-get-methods"
import "../logic/tx-utils"
import "../messages/idle-message"
import "../messages/liquidate-message"
import "../messages/supply-message"
import "../messages/supply-withdraw-message"
import "../messages/upgrade-header"
import "../storage/master-storage"


fun revert_call_process(
    my_balance: int,
    msg_value: int,
    in_msg_full: dict,
    in_msg_body: slice,
    sender_address: slice,
    addr_hash: int,
    fwd_fee: int,
    meta: dict,
    upgrade_config: dict,
    asset_config_collection: dict,
    if_active: int,
    oracles_info: dict,
    admin: slice,
    tokens_keys: dict,
    asset_dynamics_collection: dict,
    supervisor: slice,
    op: int,
    query_id: int,
) {
    var owner_address: slice = in_msg_body.loadMsgAddress();

    var revert_body: slice = in_msg_body.preloadRef()!.beginParse();

    var (
        tail_after_header: slice,
        (user_code_version: int, upgrade_info_cell: dict, upgrade_exec: int),
    ) = `user::upgrade::load_header`(revert_body);
    revert_body = tail_after_header;

    var revert_op: int = revert_body.load_op_code();
    var revert_query_id: int = revert_body.load_query_id();

    if (revert_op == OP_SUPPLY_USER) {
        var (
            asset_id: int,
            supply_amount_current: int,
            s_rate: int,
            b_rate: int,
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
        ) = parse_supply_user_message(revert_body);

        assert (
            is_slice_data_equal(
                sender_address,
                calculate_user_address(BLANK_CODE(), owner_address, subaccount_id),
            )
        ) throw ERROR_REVERT_FAKE_SENDER;

        var total_supply_principal: int;
        var total_borrow_principal: int;
        var last_accrual: int;
        var token_balance: int;
        var tracking_supply_index: int;
        var tracking_borrow_index: int;
        var awaited_supply: int;
        (
            s_rate,
            b_rate,
            total_supply_principal,
            total_borrow_principal,
            last_accrual,
            token_balance,
            tracking_supply_index,
            tracking_borrow_index,
            awaited_supply,
        ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, asset_id);

        var new_awaited_supply: int = awaited_supply - supply_amount_current;

        asset_dynamics_collection.`asset_dynamics_collection:set_packed`(
            asset_id,
            s_rate,
            b_rate,
            total_supply_principal,
            total_borrow_principal,
            last_accrual,
            token_balance,
            tracking_supply_index,
            tracking_borrow_index,
            new_awaited_supply,
        );

        msg_value -= (`fee::revert_call` + modest_fwd_fee_estimation(fwd_fee) +
            calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
            `fee::unfinished_runtime_gas` +
            storage_fees());

        var (
            jw_address_hash: int,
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
        ) = `asset_config_collection:get_unpacked`(asset_config_collection, asset_id);

        var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

        send_asset_ext(
            owner_address,
            revert_query_id,
            jw_address_hash,
            supply_amount_current,
            forward_ton_amount,
            beginCell()
                .store_op_code(OP_SUPPLY_FAIL_REVERT)
                .store_query_id(revert_query_id)
                .storeRef(custom_response_payload!)
                .endCell(),
            `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
        );

        `master::storage::save`(
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
        );

        return;
    }

    if (revert_op == OP_SUPPLY_WITHDRAW_USER) {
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
        ) = parse_supply_withdraw_user_message(revert_body);

        msg_value -= `fee::revert_call`;

        msg_value -= (modest_fwd_fee_estimation(fwd_fee) +
            calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
            `fee::unfinished_runtime_gas` +
            storage_fees());

        assert (
            is_slice_data_equal(
                sender_address,
                calculate_user_address(BLANK_CODE(), owner_address, subaccount_id),
            )
        ) throw ERROR_REVERT_FAKE_SENDER;

        var (
            jw_address_hash: int,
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
        ) = `asset_config_collection:get_unpacked`(asset_config_collection, supply_asset_id);

        var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

        send_asset_ext(
            owner_address,
            revert_query_id,
            jw_address_hash,
            supply_amount,
            forward_ton_amount,
            beginCell()
                .store_op_code(OP_SUPPLY_WITHDRAW_FAIL)
                .store_query_id(revert_query_id)
                .storeRef(custom_response_payload!)
                .endCell(),
            `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
        );

        return;
    }

    if (revert_op == OP_LIQUIDATE_USER) {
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
        ) = parse_liquidate_user_message(revert_body);

        assert (
            is_slice_data_equal(
                sender_address,
                calculate_user_address(BLANK_CODE(), owner_address, subaccount_id),
            )
        ) throw ERROR_REVERT_FAKE_SENDER;

        msg_value -= `fee::revert_call`;

        msg_value -= (modest_fwd_fee_estimation(fwd_fee) +
            calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
            `fee::unfinished_runtime_gas` +
            storage_fees());

        var (
            jw_address_hash: int,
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
        ) = `asset_config_collection:get_unpacked`(asset_config_collection, transferred_asset_id);

        var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

        send_asset_ext(
            liquidator_address,
            revert_query_id,
            jw_address_hash,
            transferred_amount,
            forward_ton_amount,
            beginCell()
                .store_op_code(OP_LIQUIDATE_FAIL_REVERT)
                .store_query_id(revert_query_id)
                .storeRef(custom_response_payload!)
                .endCell(),
            `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
        );

        return;
    }

    if (revert_op == OP_IDLE_USER) {
        var (originator_address: slice, subaccount_id: int) = parse_idle_user_message(revert_body);

        assert (
            is_slice_data_equal(
                sender_address,
                calculate_user_address(BLANK_CODE(), owner_address, subaccount_id),
            )
        ) throw ERROR_REVERT_FAKE_SENDER;

        send_message(
            originator_address,
            0,
            null,
            `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
        );

        return;
    }

    throw ERROR_WE_SCREWED_UP_REVERT;
}
