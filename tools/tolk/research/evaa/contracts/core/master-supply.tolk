import "@stdlib/gas-payments"
import "@stdlib/tvm-dicts"
import "../constants/constants"

import "../constants/errors"
import "../constants/fees"

import "../constants/logs"
import "../data/asset-config-packer"

import "../data/asset-dynamics-packer"

import "../data/basic-types"
import "../external/constants"

import "../external/ton"

import "../logic/addr-calc"
import "../logic/master-get-methods"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../logic/master-utils"

import "../logic/tx-utils"
import "../logic/utils"
import "../messages/supply-message"
import "../storage/master-storage"

import "../storage/master-upgrade"


fun master_core_logic_supply_asset_unchecked(
    query_id: int,
    user_version: int,
    user_code: dict,
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    asset_id: int,
    owner_address: slice,
    amount: int,
    message_send_mode: int,
    custom_response_payload: dict,
    fwd_fee: int,
    sender_address: slice,
    initial_sender: slice,
    msg_value: int,
    subaccount_id: int,
    return_repay_remainings_flag: int,
    custom_payload_recipient: slice?,
    custom_payload_saturation_flag: int,
): dict {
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
    ) = `asset_config_collection:get_unpacked`(asset_config_collection, asset_id);

    asset_dynamics_collection.update_old_rates_and_provided_asset_id(
        asset_config_collection,
        asset_id,
        0,
    );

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
    ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, asset_id);

    var total_supply_principal_with_awaited_supply: int = total_supply_principal +
        principal_value_supply_calc(s_rate, awaited_supply);

    var supply_user_message: dict = pack_supply_user_message(
        query_id,
        asset_id,
        amount,
        s_rate,
        b_rate,
        dust,
        max_token_amount,
        total_supply_principal_with_awaited_supply,
        total_borrow_principal,
        tracking_supply_index,
        tracking_borrow_index,
        custom_response_payload,
        subaccount_id,
        return_repay_remainings_flag,
        custom_payload_recipient,
        custom_payload_saturation_flag,
        initial_sender,
    );

    var awaited_supply_with_incoming_amount: int = awaited_supply + amount;

    var enough_fee: int = supply_min_attachment(fwd_fee, supply_user_message);

    if (msg_value < enough_fee) {
        var body: dict = beginCell()
            .store_op_code(ERROR_INCOMING_ASSET_TRANSACTION_FEES)
            .store_query_id(query_id)
            .storeRef(custom_response_payload!)
            .endCell();
        if (asset_id == `constants::ton_asset_id`) {
            send_message(
                sender_address,
                0,
                body,
                message_send_mode,
            );
        } else {
            msg_value -= (calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
                `fee::unfinished_runtime_gas` +
                storage_fees());

            var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

            respond_send_jetton(
                sender_address,
                initial_sender,
                query_id,
                amount,
                body,
                forward_ton_amount,
            );
        }
        return asset_dynamics_collection;
    }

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
        awaited_supply_with_incoming_amount,
    );

    if (asset_id == `constants::ton_asset_id`) {
        reserveToncoinsOnBalance(amount, `reserve::REGULAR`);
    }

    send_message_to_evaa_user_sc(
        BLANK_CODE(),
        user_version,
        user_code,
        owner_address,
        supply_user_message,
        message_send_mode,
        subaccount_id,
    );

    return asset_dynamics_collection;
}

fun supply_jetton(
    query_id: int,
    user_version: int,
    user_code: dict,
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    sender_address: slice,
    initial_sender: slice,
    msg_value: int,
    fwd_fee: int,
    asset_id: int,
    owner_address: slice,
    amount: int,
    custom_response_payload: dict,
    subaccount_id: int,
    return_repay_remainings_flag: int,
    custom_payload_recipient: slice?,
    custom_payload_saturation_flag: int,
): dict {
    return master_core_logic_supply_asset_unchecked(
        query_id,
        user_version,
        user_code,
        asset_config_collection,
        asset_dynamics_collection,
        asset_id,
        owner_address,
        amount,
        `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
        custom_response_payload,
        fwd_fee,
        sender_address,
        initial_sender,
        msg_value,
        subaccount_id,
        return_repay_remainings_flag,
        custom_payload_recipient,
        custom_payload_saturation_flag,
    );
}

fun supply_master_jetton_process(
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
    jetton_op_code: int,
    query_id: int,
    jetton_amount: int,
    initial_sender: slice,
    user_version: int,
    user_code: dict,
) {
    var (token_id: slice, found: int) = tokens_keys.evaaGet(256, addr_hash);

    var (
        include_user_code: int,
        recipient_address: slice,
        custom_response_payload: dict,
        subaccount_id: int,
        return_repay_remainings_flag: int,
        custom_payload_recipient: slice?,
        custom_payload_saturation_flag: int,
    ) = parse_master_supply_jetton_message(in_msg_body);

    if ((custom_payload_recipient == null)) {
        custom_payload_recipient = initial_sender;
    }

    var custom_response_payload_open: slice = custom_response_payload!.beginParse();
    var custom_response_payload_extended: dict = custom_response_payload;

    if (!custom_response_payload_open.isEmpty()) {
        custom_response_payload_extended = beginCell()
            .storeSlice(sender_address)
            .storeRef(custom_response_payload!)
            .endCell();
    }

    var addresses_not_valid: int = ~(is_valid_address(recipient_address) &
        is_valid_address(custom_payload_recipient!));
    var custom_payload_not_valid: int = ~is_valid_custom_response_payload(custom_response_payload);

    if ((addresses_not_valid | custom_payload_not_valid) != 0) {
        var error_code: int = addresses_not_valid != 0
            ? ERROR_INVALID_ADDRESS_PROVIDED
            : ERROR_CUSTOM_RESPONSE_PAYLOAD_TOO_BIG;
        msg_value -= (calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
            `fee::unfinished_runtime_gas` +
            storage_fees());

        var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

        respond_send_jetton(
            sender_address,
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

    asset_dynamics_collection = supply_jetton(
        query_id,
        user_version,
        include_user_code != 0 ? user_code : null,
        asset_config_collection,
        asset_dynamics_collection,
        sender_address,
        initial_sender,
        msg_value,
        fwd_fee,
        token_id.load_asset_id(),
        recipient_address,
        jetton_amount,
        custom_response_payload_extended,
        subaccount_id,
        return_repay_remainings_flag,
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

fun supply_ton(
    query_id: int,
    user_version: int,
    user_code: dict,
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    sender_address: slice,
    msg_value: int,
    supply_amount: int,
    fwd_fee: int,
    owner_address: slice,
    custom_response_payload: dict,
    subaccount_id: int,
    return_repay_remainings_flag: int,
    custom_payload_recipient: slice?,
    custom_payload_saturation_flag: int,
): dict {
    reserveToncoinsOnBalance(0, `reserve::INCREASE_BY_ORIGINAL_BALANCE`);
    return master_core_logic_supply_asset_unchecked(
        query_id,
        user_version,
        user_code,
        asset_config_collection,
        asset_dynamics_collection,
        `constants::ton_asset_id`,
        owner_address,
        supply_amount,
        `sendmode::CARRY_ALL_BALANCE`,

        custom_response_payload,
        fwd_fee,
        sender_address,
        sender_address,
        msg_value - supply_amount,
        subaccount_id,
        return_repay_remainings_flag,
        custom_payload_recipient,
        custom_payload_saturation_flag,
    );
}

fun supply_master_process(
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
        _,
        user_version: int,
        _,
        _,
        _,
        user_code: dict,
        _,
        _,
    ) = unpack_upgrade_config(upgrade_config);

    var (
        include_user_code: int,
        supply_amount: int,
        recipient_address: slice,
        custom_response_payload: dict,
        subaccount_id: int,
        return_repay_remainings_flag: int,
        custom_payload_recipient: slice?,
        custom_payload_saturation_flag: int,
    ) = parse_master_supply_ton_message(in_msg_body);

    if ((custom_payload_recipient == null)) {
        custom_payload_recipient = sender_address;
    }

    var custom_response_payload_open: slice = custom_response_payload!.beginParse();
    var custom_response_payload_extended: dict = custom_response_payload;

    if (!custom_response_payload_open.isEmpty()) {
        custom_response_payload_extended = beginCell()
            .storeSlice(sender_address)
            .storeRef(custom_response_payload!)
            .endCell();
    }

    var (_, is_ton_supported: int) = asset_config_collection.evaaGet(
        256,
        `constants::ton_asset_id`,
    );
    var addresses_not_valid: int = ~(is_valid_address(recipient_address) &
        is_valid_address(custom_payload_recipient!));
    var custom_payload_not_valid: int = ~is_valid_custom_response_payload(custom_response_payload);

    if ((addresses_not_valid | custom_payload_not_valid | (~is_ton_supported)) != 0) {
        var error_code: int = addresses_not_valid != 0
            ? ERROR_INVALID_ADDRESS_PROVIDED
            : (~is_ton_supported) != 0
                ? ERROR_TON_UNSUPPORTED
                : ERROR_CUSTOM_RESPONSE_PAYLOAD_TOO_BIG;
        send_message(
            sender_address,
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

    asset_dynamics_collection = supply_ton(
        query_id,
        user_version,
        include_user_code != 0 ? user_code : null,
        asset_config_collection,
        asset_dynamics_collection,
        sender_address,
        msg_value,
        supply_amount,
        fwd_fee,
        recipient_address,
        custom_response_payload_extended,
        subaccount_id,
        return_repay_remainings_flag,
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

fun supply_success_process(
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
        owner_address: slice,
        asset_id: int,
        amount_supplied: int,
        user_new_principal: int,
        repay_amount_principal: int,
        supply_amount_principal: int,
        custom_response_payload: dict,
        subaccount_id: int,
        return_repay_remainings_flag: int,
        custom_payload_recipient: slice?,
        custom_payload_saturation_flag: int,
    ) = parse_supply_success_message(in_msg_body);

    assert (
        is_slice_data_equal(
            sender_address,
            calculate_user_address(BLANK_CODE(), owner_address, subaccount_id),
        )
    ) throw ERROR_SUPPLY_SUCCESS_FAKE_SENDER;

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
    ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, asset_id);

    var repay_remainings_present: int = 0;
    if (
        (return_repay_remainings_flag != 0) & (repay_amount_principal > 0) &
        (supply_amount_principal > 0)
    ) {
        repay_remainings_present = present_value_supply_calc(s_rate, supply_amount_principal);
        supply_amount_principal = 0;
    }

    var new_total_supply: int = total_supply_principal + supply_amount_principal;
    var new_total_borrow: int = total_borrow_principal - repay_amount_principal;

    var new_awaited_supply: int = awaited_supply - amount_supplied;

    asset_dynamics_collection.`asset_dynamics_collection:set_packed`(
        asset_id,
        s_rate,
        b_rate,
        new_total_supply,
        new_total_borrow,
        last_accrual,
        token_balance + (amount_supplied - repay_remainings_present),
        tracking_supply_index,
        tracking_borrow_index,
        new_awaited_supply,
    );

    var log_data: dict = beginCell()
        .storeUint(`log::supply_success`, 8)
        .storeSlice(owner_address)
        .storeSlice(sender_address)
        .storeUint(blockchain.now(), 32)
        .storeRef(
            beginCell()
                .storeUint(asset_id, 256)
                .storeUint(amount_supplied - repay_remainings_present, 64)
                .storeInt(user_new_principal, 64)
                .storeInt(new_total_supply, 64)
                .storeInt(new_total_borrow, 64)
                .storeUint(s_rate, 64)
                .storeUint(b_rate, 64)
                .endCell(),
        )
        .storeRef(beginCell().endCell())
        .endCell();

    emit_log_simple(log_data);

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

    if (repay_remainings_present > 0) {
        var supply_success_fees: int = modest_fwd_fee_estimation(fwd_fee) + `fee::supply_success`;

        msg_value -= supply_success_fees;

        msg_value -= (calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
            `fee::unfinished_runtime_gas` +
            storage_fees());

        if (asset_id == `constants::ton_asset_id`) {
            reserveToncoinsOnBalance(
                repay_remainings_present,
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
        ) = `asset_config_collection:get_unpacked`(asset_config_collection, asset_id);

        var body: dict = pack_supply_success_and_repay_remainings_message();
        var custom_response_payload_open: slice = custom_response_payload!.beginParse();
        if (!custom_response_payload_open.isEmpty()) {
            body = pack_supply_excess_and_repay_remainings_message_with_data(
                query_id,
                custom_response_payload,
            );
        }

        var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

        send_asset_ext(
            custom_payload_recipient,
            query_id,
            jw_address_hash,
            repay_remainings_present,
            forward_ton_amount,
            body,
            `sendmode::CARRY_ALL_BALANCE`,
        );
    } else {
        reserveToncoinsOnBalance(0, `reserve::INCREASE_BY_ORIGINAL_BALANCE`);

        var body: dict = pack_supply_success_excess_message();
        var custom_response_payload_open: slice = custom_response_payload!.beginParse();
        if (!custom_response_payload_open.isEmpty()) {
            body = pack_supply_excess_message_with_data(query_id, custom_response_payload);
        }

        send_message(
            custom_payload_recipient,
            0,
            body,
            `sendmode::CARRY_ALL_BALANCE`,
        );
    }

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

fun supply_fail_process(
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
        transferred_asset_id,
        transferred_amount,
        custom_response_payload,
        subaccount_id,
        return_repay_remainings_flag,
        initial_sender,
    ) = parse_supply_fail_message(in_msg_body);

    assert (
        is_slice_data_equal(
            sender_address,
            calculate_user_address(BLANK_CODE(), owner_address, subaccount_id),
        )
    ) throw ERROR_SUPPLY_FAIL_FAKE_SENDER;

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
    ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, transferred_asset_id);

    var new_awaited_supply: int = awaited_supply - transferred_amount;

    asset_dynamics_collection.`asset_dynamics_collection:set_packed`(
        transferred_asset_id,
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

    var supply_fail_fees: int = modest_fwd_fee_estimation(fwd_fee) + `fee::supply_fail`;

    msg_value -= (supply_fail_fees +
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

    var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

    send_asset_ext(
        initial_sender,
        query_id,
        jw_address_hash,
        transferred_amount,
        forward_ton_amount,
        pack_supply_fail_message_with_data(query_id, custom_response_payload),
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

    return;
}
