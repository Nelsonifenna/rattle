import "@stdlib/gas-payments"
import "@stdlib/tvm-dicts"
import "../constants/constants"

import "../constants/errors"
import "../constants/fees"

import "../constants/logs"
import "../constants/op-codes"
import "../data/asset-config-packer"

import "../data/asset-dynamics-packer"

import "../data/basic-types"
import "../data/oracles-info"
import "../data/prices-packed"

import "../external/constants"

import "../external/ton"

import "../logic/addr-calc"
import "../logic/master-get-methods"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../logic/master-utils"

import "../logic/tx-utils"
import "../logic/utils"
import "../messages/liquidate-message"
import "../storage/master-storage"
import "../storage/master-upgrade"

import "../plugins/pyth/parse_price_feeds"
import "../plugins/pyth/pyth_request"

fun master_core_logic_liquidate_asset_unchecked(
    user_version: int,
    user_code: dict,
    query_id: int,
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    borrower_address: slice,
    collateral_asset_id: int,
    min_collateral_amount: int,
    liquidator_address: slice,
    transferred_asset_id: int,
    transferred_amount: int,
    TON_reserve_amount: int,
    custom_response_payload: dict,
    prices_packed: dict,
    fwd_fee: int,
    msg_value: int,
    subaccount_id: int,
    custom_payload_recipient: slice?,
    custom_payload_saturation_flag: int,
): dict {
    var (
        _,
        _,
        _,
        _,
        _,
        token_balance: int,
        _,
        _,
        _,
    ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, collateral_asset_id);

    asset_dynamics_collection.update_old_rates_and_provided_asset_id(
        asset_config_collection,
        collateral_asset_id,
        transferred_asset_id,
    );

    var collateral_liquidity: int = token_balance;

    var max_allowed_liquidation: int = mulDivFloor(collateral_liquidity, 3, 4);

    var liquidate_user_message: dict = pack_liquidate_user_message(
        query_id,
        asset_config_collection,
        asset_dynamics_collection,
        collateral_asset_id,
        min_collateral_amount,
        liquidator_address,
        transferred_asset_id,
        transferred_amount,
        custom_response_payload,
        prices_packed,
        subaccount_id,
        custom_payload_recipient,
        custom_payload_saturation_flag,
    );

    var enough_fee: int = liquidate_min_attachment(fwd_fee, liquidate_user_message);

    if ((min_collateral_amount > max_allowed_liquidation) | (msg_value < enough_fee)) {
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

        msg_value -= (modest_fwd_fee_estimation(fwd_fee) + `fee::liquidate_master` +
            calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
            `fee::unfinished_runtime_gas` +
            storage_fees());

        var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

        immediate_asset_refund(
            liquidator_address,
            query_id,
            jw_address_hash,
            transferred_amount,
            pack_liquidation_fail_report_message(
                min_collateral_amount > max_allowed_liquidation
                    ? build_master_liquidating_too_much_error(query_id, max_allowed_liquidation)
                    : beginCell()
                        .store_op_code(ERROR_LIQUIDATE_ASSET_TRANSACTION_FEES)
                        .store_query_id(query_id),
                custom_response_payload,
            ),
            forward_ton_amount,
        );
    } else {
        reserveToncoinsOnBalance(TON_reserve_amount, `reserve::INCREASE_BY_ORIGINAL_BALANCE`);

        send_message_to_evaa_user_sc(
            BLANK_CODE(),
            user_version,
            user_code,
            borrower_address,
            liquidate_user_message,
            `sendmode::CARRY_ALL_BALANCE`,
            subaccount_id,
        );
    }

    return asset_dynamics_collection;
}

fun liquidate_jetton(
    user_version: int,
    user_code: dict,
    query_id: int,
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    msg_value: int,
    fwd_fee: int,
    borrower_address: slice,
    collateral_asset_id: int,
    min_collateral_amount: int,
    liquidator_address: slice,
    transferred_asset_id: int,
    transferred_amount: int,
    custom_response_payload: dict,
    prices_packed: dict,
    subaccount_id: int,
    custom_payload_recipient: slice?,
    custom_payload_saturation_flag: int,
): dict {
    return master_core_logic_liquidate_asset_unchecked(
        user_version,
        user_code,
        query_id,
        asset_config_collection,
        asset_dynamics_collection,
        borrower_address,
        collateral_asset_id,
        min_collateral_amount,
        liquidator_address,
        transferred_asset_id,
        transferred_amount,
        0,
        custom_response_payload,
        prices_packed,
        fwd_fee,
        msg_value,
        subaccount_id,
        custom_payload_recipient,
        custom_payload_saturation_flag,
    );
}

fun liquidate_ton(
    user_version: int,
    user_code: dict,
    query_id: int,
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    msg_value: int,
    liquidate_incoming_amount: int,
    fwd_fee: int,
    borrower_address: slice,
    collateral_asset_id: int,
    min_collateral_amount: int,
    liquidator_address: slice,
    custom_response_payload: dict,
    prices_packed: dict,
    subaccount_id: int,
    custom_payload_recipient: slice?,
    custom_payload_saturation_flag: int,
): dict {
    return master_core_logic_liquidate_asset_unchecked(
        user_version,
        user_code,
        query_id,
        asset_config_collection,
        asset_dynamics_collection,
        borrower_address,
        collateral_asset_id,
        min_collateral_amount,
        liquidator_address,
        `constants::ton_asset_id`,

        liquidate_incoming_amount,
        liquidate_incoming_amount,
        custom_response_payload,
        prices_packed,
        fwd_fee,
        msg_value - liquidate_incoming_amount,
        subaccount_id,
        custom_payload_recipient,
        custom_payload_saturation_flag,
    );
}

fun liquidate_master_ton_pyth_process(
    my_balance: int,
    msg_value: int,
    operation_body: slice,
    initial_sender: slice,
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
    query_id: int,
    prices_packed: dict,
    feeds_map: dict,
    prices_ttl: int,
) {
    var (
        borrower_address: slice,
        collateral_asset_id: int,
        min_collateral_amount: int,
        liquidate_incoming_amount: int,
        include_user_code: int,
        requested_ref_tokens: dict,
        custom_response_payload: dict,
        subaccount_id: int,
        custom_payload_recipient: slice?,
        custom_payload_saturation_flag: int,
    ) = parse_liquidate_master_message(operation_body);

    if ((custom_payload_recipient == null)) {
        custom_payload_recipient = initial_sender;
    }

    var custom_response_payload_open: slice = custom_response_payload!.beginParse();
    var custom_response_payload_extended: dict = custom_response_payload;

    if (!custom_response_payload_open.isEmpty()) {
        custom_response_payload_extended = beginCell()
            .storeSlice(initial_sender!)
            .storeRef(custom_response_payload!)
            .endCell();
    }

    var (_, is_ton_supported: int) = asset_config_collection.evaaGet(
        256,
        `constants::ton_asset_id`,
    );
    var addresses_not_valid: int = ~(is_valid_address(borrower_address) &
        is_valid_address(custom_payload_recipient!));
    var (_, is_collateral_asset_exist: int) = asset_config_collection.evaaGet(
        256,
        collateral_asset_id,
    );
    var data_not_valid: int = (((collateral_asset_id == `constants::ton_asset_id`)) as int) |
        (~is_collateral_asset_exist);
    var custom_payload_not_valid: int = ~is_valid_custom_response_payload(custom_response_payload);

    var prices_not_valid: int;
    (prices_packed, prices_not_valid) = `packed_price:parse_check`(
        prices_packed,
        feeds_map,
        requested_ref_tokens,
        prices_ttl,
    );

    if (
        (addresses_not_valid | data_not_valid | custom_payload_not_valid | prices_not_valid |
            (~is_ton_supported)) !=
        0
    ) {
        var error_code: int = addresses_not_valid != 0
            ? ERROR_INVALID_ADDRESS_PROVIDED
            : data_not_valid != 0
                ? ERROR_INVALID_DATA
                : custom_payload_not_valid != 0
                    ? ERROR_CUSTOM_RESPONSE_PAYLOAD_TOO_BIG
                    : (~is_ton_supported) != 0 ? ERROR_TON_UNSUPPORTED : prices_not_valid;
        send_message(
            initial_sender,
            0,
            beginCell()
                .store_op_code(error_code)
                .store_query_id(query_id)
                .storeRef(custom_response_payload_extended!)
                .endCell(),
            `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
        );
        return;
    }

    var (
        _,
        user_version: int,
        _,
        _,
        _,
        user_code: dict,
        _,
        _,
    ) = unpack_upgrade_config(upgrade_config);

    asset_dynamics_collection = liquidate_ton(
        user_version,
        include_user_code != 0 ? user_code : null,
        query_id,
        asset_config_collection,
        asset_dynamics_collection,
        msg_value,
        liquidate_incoming_amount,
        fwd_fee,
        borrower_address,
        collateral_asset_id,
        min_collateral_amount,
        initial_sender,
        custom_response_payload_extended,
        prices_packed,
        subaccount_id,
        custom_payload_recipient,
        custom_payload_saturation_flag,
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

fun liquidate_unsatisfied_process(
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
    var (
        owner_address,
        liquidator_address,
        transferred_asset_id,
        transferred_amount,
        collateral_asset_id,
        min_collateral_amount,
        custom_response_payload,
        subaccount_id,
        error,
    ) = parse_liquidate_unsatisfied_message(in_msg_body);

    assert (
        is_slice_data_equal(
            sender_address,
            calculate_user_address(BLANK_CODE(), owner_address, subaccount_id),
        )
    ) throw ERROR_LIQUIDATE_UNSATISFIED_FAKE_SENDER;

    msg_value -= `fee::liquidate_unsatisfied`;

    msg_value -= (modest_fwd_fee_estimation(fwd_fee) +
        calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
        `fee::unfinished_runtime_gas` +
        storage_fees());

    var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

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

    send_asset_ext(
        liquidator_address,
        query_id,
        jw_address_hash,
        transferred_amount,
        forward_ton_amount,
        pack_liquidation_fail_report_message(
            beginCell().storeSlice(error),
            custom_response_payload,
        ),
        `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
    );

    return;
}

fun liquidate_satisfied_process(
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
    var (
        owner_address,
        liquidator_address,
        transferred_asset_id,
        delta_loan_principal,
        liquidatable_amount,
        protocol_gift,
        new_user_loan_principal,
        collateral_asset_id,
        delta_collateral_principal,
        collateral_reward,
        min_collateral_amount,
        new_user_collateral_principal,
        custom_response_payload,
        subaccount_id,
        custom_payload_recipient,
        custom_payload_saturation_flag,
    ) = parse_liquidate_satisfied_message(in_msg_body);

    var user_version: int = `upgrade_config:user_code_version`(upgrade_config);
    assert (
        is_slice_data_equal(
            sender_address,
            calculate_user_address(BLANK_CODE(), owner_address, subaccount_id),
        )
    ) throw ERROR_LIQUIDATE_SATISFIED_FAKE_SENDER;

    var transferred_amount: int = liquidatable_amount + protocol_gift;
    var (
        collateral_s_rate: int,
        collateral_b_rate: int,
        collateral_total_supply_principal: int,
        collateral_total_borrow_principal: int,
        collateral_last_accrual: int,
        collateral_token_balance: int,
        collateral_tracking_supply_index: int,
        collateral_tracking_borrow_index: int,
        collateral_awaited_supply: int,
    ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, collateral_asset_id);

    var collateral_liquidity: int = collateral_token_balance;

    if (collateral_reward <= collateral_liquidity) {
        var new_collateral_total_supply: int = collateral_total_supply_principal -
            delta_collateral_principal;
        var new_collateral_total_borrow: int = collateral_total_borrow_principal;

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
        ) = `asset_config_collection:get_unpacked`(asset_config_collection, collateral_asset_id);

        asset_dynamics_collection.`asset_dynamics_collection:set_packed`(
            collateral_asset_id,
            collateral_s_rate,
            collateral_b_rate,
            new_collateral_total_supply,
            new_collateral_total_borrow,
            collateral_last_accrual,
            collateral_token_balance - collateral_reward,
            collateral_tracking_supply_index,
            collateral_tracking_borrow_index,
            collateral_awaited_supply,
        );

        var (
            loan_s_rate: int,
            loan_b_rate: int,
            loan_total_supply_principal: int,
            loan_total_borrow_principal: int,
            loan_last_accrual: int,
            loan_token_balance: int,
            loan_tracking_supply_index: int,
            loan_tracking_borrow_index: int,
            loan_awaited_supply: int,
        ) = `asset_dynamics_collection:get_unpacked`(
            asset_dynamics_collection,
            transferred_asset_id,
        );

        var loan_new_total_supply: int = loan_total_supply_principal;
        var loan_new_total_borrow: int = loan_total_borrow_principal + delta_loan_principal;

        asset_dynamics_collection.`asset_dynamics_collection:set_packed`(
            transferred_asset_id,
            loan_s_rate,
            loan_b_rate,
            loan_new_total_supply,
            loan_new_total_borrow,

            loan_last_accrual,
            loan_token_balance + transferred_amount,
            loan_tracking_supply_index,
            loan_tracking_borrow_index,
            loan_awaited_supply,
        );

        if (custom_payload_saturation_flag != 0) {
            var custom_response_payload_open: slice = custom_response_payload!.beginParse();
            custom_response_payload = beginCell()
                .storeRef(custom_response_payload_open.loadRef())
                .storeRef(
                    beginCell()
                        .storeSlice(custom_response_payload_open.loadRef()!.beginParse())
                        .storeDict(asset_dynamics_collection)
                        .storeDict(asset_config_collection)
                        .endCell(),
                )
                .endCell();
        }

        var success_message_fee: int = modest_fwd_fee_estimation(fwd_fee) +
            `fee::liquidate_success`;

        send_message_to_evaa_user_sc_by_address(
            null,
            success_message_fee,
            user_version,
            null,
            sender_address,
            pack_liquidate_success_message(
                query_id,
                transferred_asset_id,
                delta_loan_principal,
                loan_tracking_supply_index,
                loan_tracking_borrow_index,
                collateral_asset_id,
                delta_collateral_principal,
                collateral_tracking_supply_index,
                collateral_tracking_borrow_index,
                subaccount_id,
            ),
            `sendmode::REGULAR`,
        );

        msg_value -= success_message_fee;

        msg_value -= (modest_fwd_fee_estimation(fwd_fee) + `fee::liquidate_satisfied` +
            calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
            `fee::unfinished_runtime_gas` +
            storage_fees());

        var log_data: dict = beginCell()
            .storeUint(`log::liquidate_success`, 8)
            .storeSlice(owner_address)
            .storeSlice(sender_address)
            .storeSlice(liquidator_address)
            .storeUint(blockchain.now(), 32)
            .storeRef(
                beginCell()
                    .storeUint(transferred_asset_id, 256)
                    .storeUint(transferred_amount, 64)
                    .storeInt(new_user_loan_principal, 64)
                    .storeInt(loan_new_total_supply, 64)
                    .storeInt(loan_new_total_borrow, 64)
                    .storeUint(loan_s_rate, 64)
                    .storeUint(loan_b_rate, 64)
                    .endCell(),
            )
            .storeRef(
                beginCell()
                    .storeUint(collateral_asset_id, 256)
                    .storeUint(collateral_reward, 64)
                    .storeInt(new_user_collateral_principal, 64)
                    .storeInt(new_collateral_total_supply, 64)
                    .storeInt(new_collateral_total_borrow, 64)
                    .storeUint(collateral_s_rate, 64)
                    .storeUint(collateral_b_rate, 64)
                    .endCell(),
            )
            .endCell();

        emit_log_simple(log_data);

        if (collateral_asset_id == `constants::ton_asset_id`) {
            reserveToncoinsOnBalance(
                collateral_reward,
                `reserve::INCREASE_BY_ORIGINAL_BALANCE` | `reserve::NEGATE_AMOUNT`,
            );
        } else {
            reserveToncoinsOnBalance(0, `reserve::INCREASE_BY_ORIGINAL_BALANCE`);
        }

        var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

        send_asset_ext(
            custom_payload_recipient,
            query_id,
            jw_address_hash,
            collateral_reward,
            forward_ton_amount,
            pack_liquidation_success_report_message(
                query_id,
                transferred_asset_id,
                transferred_amount,
                collateral_asset_id,
                collateral_reward,
                custom_response_payload,
            ),
            `sendmode::CARRY_ALL_BALANCE`,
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
    } else {
        var fail_message_fee: int = modest_fwd_fee_estimation(fwd_fee) + `fee::liquidate_fail`;

        send_message_to_evaa_user_sc_by_address(
            null,
            fail_message_fee,
            user_version,
            null,
            sender_address,
            pack_liquidate_fail_message(
                query_id,
                transferred_asset_id,
                delta_loan_principal,
                collateral_asset_id,
                delta_collateral_principal,
                subaccount_id,
            ),
            `sendmode::REGULAR`,
        );

        msg_value -= fail_message_fee;

        msg_value -= (modest_fwd_fee_estimation(fwd_fee) + `fee::liquidate_satisfied` +
            calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
            `fee::unfinished_runtime_gas` +
            storage_fees());

        if (transferred_asset_id == `constants::ton_asset_id`) {
            reserveToncoinsOnBalance(
                transferred_amount,
                `reserve::INCREASE_BY_ORIGINAL_BALANCE` | `reserve::NEGATE_AMOUNT`,
            );
        } else {
            reserveToncoinsOnBalance(0, `reserve::INCREASE_BY_ORIGINAL_BALANCE`);
        }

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
        if (custom_payload_saturation_flag != 0) {
            custom_response_payload = custom_response_payload!.beginParse().preloadRef();
        }

        var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

        send_asset_ext(
            liquidator_address,
            query_id,
            jw_address_hash,
            transferred_amount,
            forward_ton_amount,
            pack_liquidation_fail_report_message(
                build_master_not_enough_liquidity_error(
                    query_id,
                    collateral_liquidity,
                ),
                custom_response_payload,
            ),
            `sendmode::CARRY_ALL_BALANCE`,
        );
    }
    return;
}

fun liquidate_satisfied_handle_exception(
    my_balance: int,
    msg_value: int,
    in_msg_body: slice,
    sender_address: slice,
    fwd_fee: int,
    upgrade_config: dict,
    asset_config_collection: dict,
    query_id: int,
) {
    var (
        _,
        liquidator_address,
        transferred_asset_id,
        delta_loan_principal,
        liquidatable_amount,
        protocol_gift,
        _,
        collateral_asset_id,
        delta_collateral_principal,
        _,
        _,
        _,
        custom_response_payload,
        subaccount_id,
        custom_payload_recipient,
        custom_payload_saturation_flag,
    ) = parse_liquidate_satisfied_message(in_msg_body);

    var user_version: int = `upgrade_config:user_code_version`(upgrade_config);

    var fail_message_fee: int = modest_fwd_fee_estimation(fwd_fee) + `fee::liquidate_fail`;

    var transferred_amount: int = liquidatable_amount + protocol_gift;

    send_message_to_evaa_user_sc_by_address(
        null,
        fail_message_fee,
        user_version,
        null,
        sender_address,
        pack_liquidate_fail_message(
            query_id,
            transferred_asset_id,
            delta_loan_principal,
            collateral_asset_id,
            delta_collateral_principal,
            subaccount_id,
        ),
        `sendmode::REGULAR`,
    );

    msg_value -= fail_message_fee;

    msg_value -= (calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
        `fee::unfinished_runtime_gas` +
        storage_fees());

    if (transferred_asset_id == `constants::ton_asset_id`) {
        reserveToncoinsOnBalance(
            transferred_amount,
            `reserve::INCREASE_BY_ORIGINAL_BALANCE` | `reserve::NEGATE_AMOUNT`,
        );
    } else {
        reserveToncoinsOnBalance(0, `reserve::INCREASE_BY_ORIGINAL_BALANCE`);
    }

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
        query_id,
        jw_address_hash,
        transferred_amount,
        forward_ton_amount,
        pack_liquidation_fail_report_message(
            build_execution_crashed_error(query_id),
            custom_response_payload,
        ),
        `sendmode::CARRY_ALL_BALANCE`,
    );
}

fun liquidate_master_jetton_pyth_process(
    my_balance: int,
    msg_value: int,
    evaa_operation_slice: slice,
    master_jw_address: slice,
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
    query_id: int,
    jetton_amount: int,
    initial_sender: slice,
    prices_packed: dict,
    feeds_data: dict,
    prices_ttl: int,
) {
    var (
        borrower_address: slice,
        collateral_asset_id: int,
        min_collateral_amount: int,
        _,
        include_user_code: int,
        requested_ref_tokens: dict,
        custom_response_payload: dict,
        subaccount_id: int,
        custom_payload_recipient: slice?,
        custom_payload_saturation_flag: int,
    ) = parse_liquidate_master_message(evaa_operation_slice);

    if ((custom_payload_recipient == null)) {
        custom_payload_recipient = initial_sender;
    }

    var custom_response_payload_open: slice = custom_response_payload!.beginParse();
    var custom_response_payload_extended: dict = custom_response_payload;

    if (!custom_response_payload_open.isEmpty()) {
        custom_response_payload_extended = beginCell()
            .storeSlice(initial_sender!)
            .storeRef(custom_response_payload!)
            .endCell();
    }

    try {
        var (token_id: slice, _) = tokens_keys.evaaGet(256, addr_hash);
        var transferred_asset_id: int = token_id.load_asset_id();

        var prices_not_valid: int;
        (prices_packed, prices_not_valid) = `packed_price:parse_check`(
            prices_packed,
            feeds_data,
            requested_ref_tokens,
            prices_ttl,
        );

        if (prices_not_valid != 0) {
            msg_value -= (modest_fwd_fee_estimation(fwd_fee) + `fee::liquidate_master` +
                calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
                `fee::unfinished_runtime_gas` +
                storage_fees());

            var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

            respond_send_jetton(
                master_jw_address,
                initial_sender,
                query_id,
                jetton_amount,
                beginCell()
                    .store_op_code(prices_not_valid)
                    .store_query_id(query_id)
                    .storeRef(custom_response_payload_extended!)
                    .endCell(),
                forward_ton_amount,
            );
            return;
        }

        var (
            _,
            user_version: int,
            _,
            _,
            _,
            user_code: dict,
            _,
            _,
        ) = unpack_upgrade_config(upgrade_config);

        asset_dynamics_collection = liquidate_jetton(
            user_version,
            include_user_code != 0 ? user_code : null,
            query_id,
            asset_config_collection,
            asset_dynamics_collection,
            msg_value,
            fwd_fee,
            borrower_address,
            collateral_asset_id,
            min_collateral_amount,
            initial_sender,
            transferred_asset_id,
            jetton_amount,
            custom_response_payload_extended,
            prices_packed,
            subaccount_id,
            custom_payload_recipient,
            custom_payload_saturation_flag,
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
    } catch (error_code) {
        msg_value -= (modest_fwd_fee_estimation(fwd_fee) + `fee::liquidate_master` +
            calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
            `fee::unfinished_runtime_gas` +
            storage_fees());

        var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

        respond_send_jetton(
            master_jw_address,
            initial_sender,
            query_id,
            jetton_amount,
            beginCell()
                .store_op_code(error_code)
                .store_query_id(query_id)
                .storeRef(custom_response_payload_extended!)
                .endCell(),
            forward_ton_amount,
        );
    }
    return;
}

fun liquidate_master_jetton_request(
    my_balance: int,
    msg_value: int,
    in_msg_full: dict,
    in_msg_body: slice,
    master_jw_address: slice,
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
    jetton_op_code: int,
    query_id: int,
    jetton_amount: int,
    initial_sender: slice,
    user_version: int,
    user_code: dict,
) {
    var prices_data_args: dict = in_msg_body.loadRef();
    var evaa_operation_cell: dict = in_msg_body.loadRef();

    var (
        borrower_address: slice,
        collateral_asset_id: int,
        _,
        _,
        _,
        _,
        custom_response_payload: dict,
        _,
        custom_payload_recipient: slice?,
        _,
    ) = parse_liquidate_master_message(evaa_operation_cell!.beginParse());

    var (
        prices_packed: dict,
        target_feeds: dict,
        feeds_len: int,
        min_publish_gap: int,
        max_staleness: int,
    ) = unpack_prices_data_args(prices_data_args);

    var custom_response_payload_open: slice = custom_response_payload!.beginParse();
    var custom_response_payload_extended: dict = custom_response_payload;

    if (!custom_response_payload_open.isEmpty()) {
        custom_response_payload_extended = beginCell()
            .storeSlice(initial_sender!)
            .storeRef(custom_response_payload!)
            .endCell();
    }

    var (token_id: slice, _) = tokens_keys.evaaGet(256, addr_hash);
    var transferred_asset_id: int = token_id.load_asset_id();

    var (
        pyth_address,
        _,
        _,
        pyth_compute_base_gas,
        pyth_compute_per_update_gas,
        pyth_single_update_fee,
    ) = parse_oracles_info(oracles_info!.beginParse());
    var required_fee: int = calculate_pyth_update_fee(
        pyth_compute_base_gas,
        pyth_compute_per_update_gas,
        pyth_single_update_fee,
        feeds_len,
    );

    var addresses_not_valid: int = ~(is_valid_address(borrower_address) &
        is_valid_address(custom_payload_recipient!));
    var custom_payload_not_valid: int = ~is_valid_custom_response_payload(custom_response_payload);

    var (_, is_collateral_asset_exist: int) = asset_config_collection.evaaGet(
        256,
        collateral_asset_id,
    );

    var data_not_valid: int = (((collateral_asset_id == transferred_asset_id)) as int) |
        (~is_collateral_asset_exist);
    var fee_not_enough: int = (msg_value < required_fee) as int;

    if ((addresses_not_valid | custom_payload_not_valid | data_not_valid | fee_not_enough) != 0) {
        msg_value -= (modest_fwd_fee_estimation(fwd_fee) + `fee::liquidate_master` +
            calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
            `fee::unfinished_runtime_gas` +
            storage_fees());

        var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

        var error_code: int = addresses_not_valid != 0
            ? ERROR_INVALID_ADDRESS_PROVIDED
            : data_not_valid != 0
                ? ERROR_INVALID_DATA
                : custom_payload_not_valid != 0
                    ? ERROR_CUSTOM_RESPONSE_PAYLOAD_TOO_BIG
                    : ERROR_PYTH_FEEDS_UPDATE_TRANSACTION_FEES;
        respond_send_jetton(
            master_jw_address,
            initial_sender,
            query_id,
            jetton_amount,
            beginCell()
                .store_op_code(error_code)
                .store_query_id(query_id)
                .storeRef(custom_response_payload_extended!)
                .endCell(),
            forward_ton_amount,
        );
        return;
    }

    var operation_body: dict = beginCell()
        .storeRef(evaa_operation_cell!)
        .storeSlice(master_jw_address)
        .store_amount(jetton_amount)
        .storeSlice(initial_sender!)
        .endCell();

    var operation_payload: dict = beginCell()
        .store_op_code(OP_LIQUIDATE_MASTER_JETTON_PROCESS)
        .storeUint(query_id, 64)
        .storeRef(operation_body!)
        .endCell();

    request_price_feeds(
        pyth_address,
        min_publish_gap,
        max_staleness,
        prices_packed,
        target_feeds,
        operation_payload,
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

fun liquidate_handle_pyth_error_response(
    query_id: int,
    msg_value: int,
    fwd_fee: int,
    pyth_error_code: int,
    operation_body: slice,
) {
    var (
        evaa_operation_slice: slice,
        master_jw_address: slice,
        addr_hash: int,
        jetton_amount: int,
        initial_sender: slice,
    ) = unpack_liquidate_master_jetton(operation_body);

    var (
        _,
        _,
        _,
        _,
        _,
        _,
        custom_response_payload: dict,
        _,
        _,
        _,
    ) = parse_liquidate_master_message(evaa_operation_slice);

    var custom_response_payload_open: slice = custom_response_payload!.beginParse();
    var custom_response_payload_extended: dict = custom_response_payload;

    if (!custom_response_payload_open.isEmpty()) {
        custom_response_payload_extended = beginCell()
            .storeSlice(initial_sender!)
            .storeRef(custom_response_payload!)
            .endCell();
    }

    msg_value -= (modest_fwd_fee_estimation(fwd_fee) + `fee::liquidate_master` +
        calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
        `fee::unfinished_runtime_gas` +
        storage_fees());

    var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

    send_asset_ext(
        initial_sender,
        query_id,
        addr_hash,
        jetton_amount,
        forward_ton_amount,
        beginCell()
            .store_op_code(ERROR_PYTH_ERROR_ON_LIQUIDATE)
            .store_op_code(pyth_error_code)
            .storeRef(custom_response_payload_extended!)
            .endCell(),
        `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
    );
}

fun liquidate_master_ton_pyth_handle_exception(
    sender_address: slice,
    query_id: int,
    error_code: int,
    in_msg_full: dict,
) {
    send_message(
        sender_address,
        0,
        beginCell()
            .store_op_code(error_code)
            .store_query_id(query_id)
            .storeRef(in_msg_full!)
            .endCell(),
        `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
    );

    return;
}
