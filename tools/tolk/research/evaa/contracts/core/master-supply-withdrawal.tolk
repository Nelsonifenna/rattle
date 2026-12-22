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

// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../data/prices-packed"

import "../external/constants"

import "../external/ton"

import "../logic/addr-calc"
import "../logic/master-get-methods"
import "../logic/master-utils"

import "../logic/tx-utils"
import "../logic/utils"
import "../messages/liquidate-message"

import "../messages/supply-withdraw-message"
import "../storage/master-storage"

import "../storage/master-upgrade"

import "../plugins/pyth/pyth_request"


fun master_core_logic_supply_withdraw(
    query_id: int,
    user_version: int,
    user_code: dict,
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    initial_sender: slice,
    supply_amount: int,
    supply_asset_id: int,
    withdraw_amount: int,
    withdraw_asset_id: int,
    recipient_address_of_withdraw: slice,
    prices_packed: dict,
    message_send_mode: int,
    msg_value: int,
    fwd_fee: int,
    ton_amount_for_repay_remainings: int,
    custom_response_payload: dict,
    subaccount_id: int,
    return_repay_remainings_flag: int,
    custom_payload_saturation_flag: int,
): dict {
    if (supply_amount != 0) {
        asset_dynamics_collection.update_old_rates_and_provided_asset_id(
            asset_config_collection,
            supply_asset_id,
            0,
        );
    }

    asset_dynamics_collection.update_old_rates_and_provided_asset_id(
        asset_config_collection,
        withdraw_asset_id,
        0,
    );

    if (ton_amount_for_repay_remainings < `fee::repay_remainings_tx`) {
        ton_amount_for_repay_remainings = `fee::repay_remainings_tx`;
    }

    var supply_withdraw_user_message: dict = pack_supply_withdraw_user_message(
        query_id,
        supply_amount,
        supply_asset_id,
        withdraw_amount,
        withdraw_asset_id,
        recipient_address_of_withdraw,
        prices_packed,
        asset_config_collection,
        asset_dynamics_collection,
        ton_amount_for_repay_remainings,
        custom_response_payload,
        subaccount_id,
        return_repay_remainings_flag,
        custom_payload_saturation_flag,
    );

    var enough_fee: int = supply_withdraw_min_attachment(fwd_fee, supply_withdraw_user_message) +
        ton_amount_for_repay_remainings;

    if (msg_value < enough_fee) {
        var body: dict = beginCell()
            .store_op_code(ERROR_SUPPLY_WITHDRAW_MASTER_TRANSACTION_FEES)
            .store_query_id(query_id)
            .storeRef(custom_response_payload!)
            .endCell();
        if (supply_asset_id == `constants::ton_asset_id`) {
            send_message(
                initial_sender,
                0,
                body,
                message_send_mode,
            );
        } else {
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

            msg_value -= (modest_fwd_fee_estimation(fwd_fee) + `fee::supply_withdraw_master` +
                calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
                `fee::unfinished_runtime_gas` +
                storage_fees());

            var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

            immediate_asset_refund(
                initial_sender,
                query_id,
                jw_address_hash,
                supply_amount,
                body,
                forward_ton_amount,
            );
        }
        return asset_dynamics_collection;
    }

    if (supply_asset_id == `constants::ton_asset_id`) {
        reserveToncoinsOnBalance(supply_amount, `reserve::REGULAR`);
    }

    send_message_to_evaa_user_sc(
        BLANK_CODE(),
        user_version,
        user_code,
        initial_sender,
        supply_withdraw_user_message,
        message_send_mode,
        subaccount_id,
    );

    return asset_dynamics_collection;
}

fun supply_withdraw_ton(
    query_id: int,
    user_version: int,
    user_code: dict,
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    initial_sender: slice,
    supply_amount: int,
    supply_asset_id: int,
    withdraw_amount: int,
    withdraw_asset_id: int,
    recipient_address_of_withdraw: slice,
    prices_packed: dict,
    msg_value: int,
    fwd_fee: int,
    ton_amount_for_repay_remainings: int,
    custom_response_payload: dict,
    subaccount_id: int,
    return_repay_remainings_flag: int,
    custom_payload_saturation_flag: int,
): dict {
    reserveToncoinsOnBalance(0, `reserve::INCREASE_BY_ORIGINAL_BALANCE`);
    return master_core_logic_supply_withdraw(
        query_id,
        user_version,
        user_code,
        asset_config_collection,
        asset_dynamics_collection,
        initial_sender,
        supply_amount,
        supply_asset_id,
        withdraw_amount,
        withdraw_asset_id,
        recipient_address_of_withdraw,
        prices_packed,
        `sendmode::CARRY_ALL_BALANCE`,
        msg_value - supply_amount,
        fwd_fee,
        ton_amount_for_repay_remainings,
        custom_response_payload,
        subaccount_id,
        return_repay_remainings_flag,
        custom_payload_saturation_flag,
    );
}

fun supply_withdraw_master_ton_pyth_process(
    my_balance: int,
    msg_value: int,
    in_msg_body: slice,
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
    op: int,
    query_id: int,
    prices_packed: dict,
    feeds_data: dict,
    prices_ttl: int,
) {
    var (
        supply_amount: int,
        withdraw_amount: int,
        withdraw_asset_id: int,
        recipient_address_of_withdraw: slice,
        include_user_code: int,
        requested_ref_tokens: dict,
        ton_amount_for_repay_remainings: int,
        custom_response_payload: dict,
        subaccount_id: int,
        return_repay_remainings_flag: int,
        custom_payload_saturation_flag: int,
    ) = parse_supply_withdraw_master_message(in_msg_body, 0);

    var supply_asset_id: int = `constants::ton_asset_id`;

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
    var ton_supply_not_supported: int = (~is_ton_supported) & ((supply_amount != 0) as int);
    var addresses_not_valid: int = ~is_valid_address(recipient_address_of_withdraw);
    var custom_payload_not_valid: int = ~is_valid_custom_response_payload(custom_response_payload);
    var prices_error: int = 0;
    if (!(prices_packed == null)) {
        (prices_packed, prices_error) = `packed_price:parse_check`(
            prices_packed,
            feeds_data,
            requested_ref_tokens,
            prices_ttl,
        );
    }
    var (_, is_withdraw_asset_exist: int) = asset_config_collection.evaaGet(256, withdraw_asset_id);

    var data_not_valid: int = ((((supply_asset_id == withdraw_asset_id) &
        (supply_amount != 0))) as int) |
        (~is_withdraw_asset_exist);

    if (
        (addresses_not_valid | custom_payload_not_valid | prices_error | data_not_valid |
            ton_supply_not_supported) !=
        0
    ) {
        var error_code: int = addresses_not_valid != 0
            ? ERROR_INVALID_ADDRESS_PROVIDED
            : custom_payload_not_valid != 0
                ? ERROR_CUSTOM_RESPONSE_PAYLOAD_TOO_BIG
                : prices_error != 0
                    ? prices_error
                    : ton_supply_not_supported != 0 ? ERROR_TON_UNSUPPORTED : ERROR_INVALID_DATA;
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

    asset_dynamics_collection = supply_withdraw_ton(
        query_id,
        user_version,
        include_user_code != 0 ? user_code : null,
        asset_config_collection,
        asset_dynamics_collection,
        initial_sender,
        supply_amount,
        supply_asset_id,
        withdraw_amount,
        withdraw_asset_id,
        recipient_address_of_withdraw,
        prices_packed,
        msg_value,
        fwd_fee,
        ton_amount_for_repay_remainings,
        custom_response_payload_extended,
        subaccount_id,
        return_repay_remainings_flag,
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

fun supply_withdraw_handle_exception(
    my_balance: int,
    msg_value: int,
    in_msg_body: slice,
    sender_address: slice,
    fwd_fee: int,
    upgrade_config: dict,
    asset_config_collection: dict,
    query_id: int,
    error_code: int,
) {
    var (
        _,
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
    ) = parse_supply_withdraw_master_message(in_msg_body, 0);

    var custom_response_payload_open: slice = custom_response_payload!.beginParse();
    var custom_response_payload_extended: dict = custom_response_payload;
    if (!custom_response_payload_open.isEmpty()) {
        custom_response_payload_extended = beginCell()
            .storeSlice(sender_address)
            .storeRef(custom_response_payload!)
            .endCell();
    }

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

fun supply_withdraw_jetton(
    query_id: int,
    user_version: int,
    user_code: dict,
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    initial_sender: slice,
    supply_amount: int,
    supply_asset_id: int,
    withdraw_amount: int,
    withdraw_asset_id: int,
    recipient_address_of_withdraw: slice,
    prices_packed: dict,
    msg_value: int,
    fwd_fee: int,
    ton_amount_for_repay_remainings: int,
    custom_response_payload: dict,
    subaccount_id: int,
    return_repay_remainings_flag: int,
    custom_payload_saturation_flag: int,
): dict {
    return master_core_logic_supply_withdraw(
        query_id,
        user_version,
        user_code,
        asset_config_collection,
        asset_dynamics_collection,
        initial_sender,
        supply_amount,
        supply_asset_id,
        withdraw_amount,
        withdraw_asset_id,
        recipient_address_of_withdraw,
        prices_packed,
        `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
        msg_value + 1,
        fwd_fee,
        ton_amount_for_repay_remainings,
        custom_response_payload,
        subaccount_id,
        return_repay_remainings_flag,
        custom_payload_saturation_flag,
    );
}

fun supply_withdraw_master_jetton_pyth_process(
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
        _,
        withdraw_amount: int,
        withdraw_asset_id: int,
        recipient_address_of_withdraw: slice,
        include_user_code: int,
        requested_ref_tokens: dict,
        ton_amount_for_repay_remainings: int,
        custom_response_payload: dict,
        subaccount_id: int,
        return_repay_remainings_flag: int,
        custom_payload_saturation_flag: int,
    ) = parse_supply_withdraw_master_message(evaa_operation_slice, (-1));

    var (supply_token_id: slice, found: int) = tokens_keys.evaaGet(256, addr_hash);
    var supply_asset_id: int = supply_token_id.load_asset_id();
    var supply_amount: int = jetton_amount;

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

    var custom_response_payload_open: slice = custom_response_payload!.beginParse();
    var custom_response_payload_extended: dict = custom_response_payload;
    if (!custom_response_payload_open.isEmpty()) {
        custom_response_payload_extended = beginCell()
            .storeSlice(initial_sender!)
            .storeRef(custom_response_payload!)
            .endCell();
    }

    try {
        var prices_error: int;
        (prices_packed, prices_error) = `packed_price:parse_check`(
            prices_packed,
            feeds_data,
            requested_ref_tokens,
            prices_ttl,
        );

        if (prices_error != 0) {
            var error_code: int = prices_error;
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

            msg_value -= (modest_fwd_fee_estimation(fwd_fee) + `fee::supply_withdraw_master` +
                calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
                `fee::unfinished_runtime_gas` +
                storage_fees());

            var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

            immediate_asset_refund(
                initial_sender,
                query_id,
                jw_address_hash,
                supply_amount,
                beginCell()
                    .store_op_code(error_code)
                    .store_query_id(query_id)
                    .storeRef(custom_response_payload_extended!)
                    .endCell(),
                forward_ton_amount,
            );
            return;
        }

        asset_dynamics_collection = supply_withdraw_jetton(
            query_id,
            user_version,
            include_user_code != 0 ? user_code : null,
            asset_config_collection,
            asset_dynamics_collection,
            initial_sender,
            supply_amount,
            supply_asset_id,
            withdraw_amount,
            withdraw_asset_id,
            recipient_address_of_withdraw,
            prices_packed,
            msg_value,
            fwd_fee,
            ton_amount_for_repay_remainings,
            custom_response_payload_extended,
            subaccount_id,
            return_repay_remainings_flag,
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

        msg_value -= (modest_fwd_fee_estimation(fwd_fee) + `fee::supply_withdraw_master` +
            calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
            `fee::unfinished_runtime_gas` +
            storage_fees());

        var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

        immediate_asset_refund(
            initial_sender,
            query_id,
            jw_address_hash,
            supply_amount,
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

fun supply_withdraw_master_jetton_without_prices_process(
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
    var (
        _,
        withdraw_amount: int,
        withdraw_asset_id: int,
        recipient_address_of_withdraw: slice,
        include_user_code: int,
        _,
        ton_amount_for_repay_remainings: int,
        custom_response_payload: dict,
        subaccount_id: int,
        return_repay_remainings_flag: int,
        custom_payload_saturation_flag: int,
    ) = parse_supply_withdraw_master_message(in_msg_body, (-1));

    var (supply_token_id: slice, found: int) = tokens_keys.evaaGet(256, addr_hash);
    var supply_asset_id: int = supply_token_id.load_asset_id();
    var supply_amount: int = jetton_amount;

    (
        _,
        user_version,
        _,
        _,
        _,
        user_code,
        _,
        _,
    ) = unpack_upgrade_config(upgrade_config);

    var custom_response_payload_open: slice = custom_response_payload!.beginParse();
    var custom_response_payload_extended: dict = custom_response_payload;
    if (!custom_response_payload_open.isEmpty()) {
        custom_response_payload_extended = beginCell()
            .storeSlice(initial_sender!)
            .storeRef(custom_response_payload!)
            .endCell();
    }

    var addresses_not_valid: int = ~is_valid_address(recipient_address_of_withdraw);
    var custom_payload_not_valid: int = ~is_valid_custom_response_payload(custom_response_payload);
    var (_, is_withdraw_asset_exist: int) = asset_config_collection.evaaGet(256, withdraw_asset_id);

    var data_not_valid: int = (((supply_asset_id == withdraw_asset_id)) as int) |
        (~is_withdraw_asset_exist);

    if ((addresses_not_valid | custom_payload_not_valid | data_not_valid) != 0) {
        msg_value -= (modest_fwd_fee_estimation(fwd_fee) + `fee::supply_withdraw_master` +
            calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
            `fee::unfinished_runtime_gas` +
            storage_fees());

        var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

        var error_code: int = addresses_not_valid != 0
            ? ERROR_INVALID_ADDRESS_PROVIDED
            : custom_payload_not_valid != 0
                ? ERROR_CUSTOM_RESPONSE_PAYLOAD_TOO_BIG
                : ERROR_INVALID_DATA;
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

    asset_dynamics_collection = supply_withdraw_jetton(
        query_id,
        user_version,
        include_user_code != 0 ? user_code : null,
        asset_config_collection,
        asset_dynamics_collection,
        initial_sender,
        supply_amount,
        supply_asset_id,
        withdraw_amount,
        withdraw_asset_id,
        recipient_address_of_withdraw,
        null,
        msg_value,
        fwd_fee,
        ton_amount_for_repay_remainings,
        custom_response_payload_extended,
        subaccount_id,
        return_repay_remainings_flag,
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

fun supply_withdraw_master_jetton_request_process(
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
        _,
        _,
        withdraw_asset_id: int,
        recipient_address_of_withdraw: slice,
        _,
        _,
        _,
        custom_response_payload: dict,
        _,
        _,
        _,
    ) = parse_supply_withdraw_master_message(evaa_operation_cell!.beginParse(), (-1));

    var (supply_token_id: slice, found: int) = tokens_keys.evaaGet(256, addr_hash);
    var supply_asset_id: int = supply_token_id.load_asset_id();
    var supply_amount: int = jetton_amount;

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

    var addresses_not_valid: int = ~is_valid_address(recipient_address_of_withdraw);
    var custom_payload_not_valid: int = ~is_valid_custom_response_payload(custom_response_payload);
    var (_, is_withdraw_asset_exist: int) = asset_config_collection.evaaGet(256, withdraw_asset_id);
    var data_not_valid: int = (((supply_asset_id == withdraw_asset_id)) as int) |
        (~is_withdraw_asset_exist);
    var fee_not_enough: int = (msg_value < required_fee) as int;

    if ((addresses_not_valid | custom_payload_not_valid | data_not_valid | fee_not_enough) != 0) {
        msg_value -= (modest_fwd_fee_estimation(fwd_fee) + `fee::supply_withdraw_master` +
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
            supply_amount,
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
        .store_amount(supply_amount)
        .storeSlice(initial_sender!)
        .endCell();

    var operation_payload: dict = beginCell()
        .store_op_code(OP_SUPPLY_WITHDRAW_MASTER_JETTON)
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

fun supply_withdraw_unsatisfied_process(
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
        supply_amount: int,
        supply_asset_id: int,
        ton_amount_for_repay_remainings: int,
        custom_response_payload: dict,
        subaccount_id: int,
    ) = parse_supply_withdraw_unsatisfied_message(in_msg_body);

    assert (
        is_slice_data_equal(
            sender_address,
            calculate_user_address(BLANK_CODE(), owner_address, subaccount_id),
        )
    ) throw ERROR_SUPPLY_WITHDRAW_UNSATISFIED_FAKE_SENDER;

    {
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

        var supply_withdraw_unsatisfied_fees: int = modest_fwd_fee_estimation(fwd_fee) +
            `fee::supply_withdraw_unsatisfied`;
        msg_value -= supply_withdraw_unsatisfied_fees;

        msg_value -= (calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
            `fee::unfinished_runtime_gas` +
            storage_fees());

        var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

        send_asset_ext(
            owner_address,
            query_id,
            jw_address_hash,
            supply_amount,
            forward_ton_amount,
            pack_supply_withdraw_excess_message_with_data(
                OP_SUPPLY_WITHDRAW_FAIL,
                query_id,
                custom_response_payload,
            ),
            `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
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

fun supply_withdraw_satisfied_process(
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
        supply_amount: int,
        supply_asset_id: int,
        supply_new_principal: int,
        repay_amount_principal: int,
        supply_amount_principal: int,
        withdraw_amount: int,
        withdraw_asset_id: int,
        recipient_address_of_withdraw: slice,
        withdraw_new_principal: int,
        borrow_amount_principal: int,
        reclaim_amount_principal: int,
        ton_amount_for_repay_remainings: int,
        custom_response_payload: dict,
        subaccount_id: int,
        return_repay_remainings_flag: int,
        custom_payload_saturation_flag: int,
    ) = parse_supply_withdraw_satisfied_message(in_msg_body);

    var user_version: int = `upgrade_config:user_code_version`(upgrade_config);
    assert (
        is_slice_data_equal(
            sender_address,
            calculate_user_address(BLANK_CODE(), owner_address, subaccount_id),
        )
    ) throw ERROR_SUPPLY_WITHDRAW_SATISFIED_FAKE_SENDER;

    var new_total_supply_in: int = 0;
    var new_total_borrow_in: int = 0;
    var s_rate_in: int = 0;
    var b_rate_in: int = 0;
    var repay_remainings_present: int = 0;
    if (supply_amount != 0) {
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

        var total_supply_principal: int;
        var total_borrow_principal: int;
        var last_accrual: int;
        var token_balance: int;
        var tracking_supply_index: int;
        var tracking_borrow_index: int;
        var awaited_supply: int;
        (
            s_rate_in,
            b_rate_in,
            total_supply_principal,
            total_borrow_principal,
            last_accrual,
            token_balance,
            tracking_supply_index,
            tracking_borrow_index,
            awaited_supply,
        ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, supply_asset_id);

        var awaited_supply_principal: int = principal_value_supply_calc(s_rate_in, awaited_supply);

        var awaited_total_supply_principal: int = total_supply_principal +
            awaited_supply_principal +
            supply_amount_principal;

        if (
            (awaited_total_supply_principal > max_token_amount) & (max_token_amount != 0) &
            (supply_amount_principal > 0)
        ) {
            var satisfied_message_fee: int = modest_fwd_fee_estimation(fwd_fee) +
                `fee::supply_withdraw_satisfied`;
            msg_value -= satisfied_message_fee;

            msg_value -= (calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
                `fee::unfinished_runtime_gas` +
                storage_fees());

            send_message_to_evaa_user_sc_by_address(
                null,
                satisfied_message_fee,
                user_version,
                null,
                sender_address,
                pack_supply_withdraw_fail_message(
                    query_id,
                    supply_asset_id,
                    repay_amount_principal + supply_amount_principal,
                    withdraw_asset_id,
                    borrow_amount_principal + reclaim_amount_principal,
                    subaccount_id,
                ),
                `sendmode::REGULAR`,
            );

            if (supply_asset_id == `constants::ton_asset_id`) {
                reserveToncoinsOnBalance(
                    supply_amount,
                    `reserve::INCREASE_BY_ORIGINAL_BALANCE` | `reserve::NEGATE_AMOUNT`,
                );
            } else {
                reserveToncoinsOnBalance(0, `reserve::INCREASE_BY_ORIGINAL_BALANCE`);
            }

            var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

            send_asset_ext(
                owner_address,
                query_id,
                jw_address_hash,
                supply_amount,
                forward_ton_amount,
                pack_supply_withdraw_excess_message_with_data(
                    OP_SUPPLY_WITHDRAW_FAIL,
                    query_id,
                    custom_response_payload,
                ),
                `sendmode::CARRY_ALL_BALANCE`,
            );

            return;
        }

        if (
            (return_repay_remainings_flag != 0) & (repay_amount_principal > 0) &
            (supply_amount_principal > 0)
        ) {
            repay_remainings_present = present_value(s_rate_in, b_rate_in, supply_amount_principal);
            supply_amount_principal = 0;
        }

        new_total_supply_in = total_supply_principal + supply_amount_principal;
        new_total_borrow_in = total_borrow_principal - repay_amount_principal;

        asset_dynamics_collection.`asset_dynamics_collection:set_packed`(
            supply_asset_id,
            s_rate_in,
            b_rate_in,
            new_total_supply_in,
            new_total_borrow_in,
            last_accrual,
            token_balance + (supply_amount - repay_remainings_present),
            tracking_supply_index,
            tracking_borrow_index,
            awaited_supply,
        );
    }

    var new_total_supply_out: int = 0;
    var new_total_borrow_out: int = 0;
    var s_rate_out: int = 0;
    var b_rate_out: int = 0;
    {
        var total_supply_principal: int;
        var total_borrow_principal: int;
        var last_accrual: int;
        var token_balance: int;
        var tracking_supply_index: int;
        var tracking_borrow_index: int;
        var awaited_supply: int;
        (
            s_rate_out,
            b_rate_out,
            total_supply_principal,
            total_borrow_principal,
            last_accrual,
            token_balance,
            tracking_supply_index,
            tracking_borrow_index,
            awaited_supply,
        ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, withdraw_asset_id);

        var asset_liquidity_minus_reserves: int = get_asset_liquidity_minus_reserves(
            total_supply_principal,
            total_borrow_principal,
            s_rate_out,
            b_rate_out,
            token_balance,
        );

        var asset_liquidity: int = token_balance;
        var borrow_amount_present: int = present_value_borrow_calc(
            b_rate_out,
            borrow_amount_principal,
        );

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
            _,
            _,
            _,
            _,
            _,
            _,
            _,
            borrow_cap: int,
            _,
            _,
            _,
        ) = `asset_config_collection:get_unpacked`(asset_config_collection, withdraw_asset_id);

        if (
            (withdraw_amount > asset_liquidity) |
            (borrow_amount_present > asset_liquidity_minus_reserves) |
            ((borrow_amount_principal + total_borrow_principal > borrow_cap) & (borrow_cap >= 0))
        ) {
            var satisfied_message_fee: int = modest_fwd_fee_estimation(fwd_fee) +
                `fee::supply_withdraw_satisfied`;

            msg_value -= satisfied_message_fee;

            msg_value -= (calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
                `fee::unfinished_runtime_gas` +
                storage_fees());

            send_message_to_evaa_user_sc_by_address(
                null,
                satisfied_message_fee,
                user_version,
                null,
                sender_address,
                pack_supply_withdraw_fail_message(
                    query_id,
                    supply_asset_id,
                    repay_amount_principal + supply_amount_principal,
                    withdraw_asset_id,
                    borrow_amount_principal + reclaim_amount_principal,
                    subaccount_id,
                ),
                `sendmode::REGULAR`,
            );

            if (supply_asset_id == `constants::ton_asset_id`) {
                reserveToncoinsOnBalance(
                    supply_amount,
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
            ) = `asset_config_collection:get_unpacked`(asset_config_collection, supply_asset_id);

            var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

            send_asset_ext(
                owner_address,
                query_id,
                jw_address_hash,
                supply_amount,
                forward_ton_amount,
                pack_supply_withdraw_excess_message_with_data(
                    OP_SUPPLY_WITHDRAW_FAIL,
                    query_id,
                    custom_response_payload,
                ),
                `sendmode::CARRY_ALL_BALANCE`,
            );

            return;
        }

        new_total_supply_out = total_supply_principal - reclaim_amount_principal;
        new_total_borrow_out = total_borrow_principal + borrow_amount_principal;

        asset_dynamics_collection.`asset_dynamics_collection:set_packed`(
            withdraw_asset_id,
            s_rate_out,
            b_rate_out,
            new_total_supply_out,
            new_total_borrow_out,
            last_accrual,
            token_balance - withdraw_amount,
            tracking_supply_index,
            tracking_borrow_index,
            awaited_supply,
        );
    }

    var success_message_fee: int = modest_fwd_fee_estimation(fwd_fee) +
        `fee::supply_withdraw_success`;
    msg_value -= success_message_fee;

    send_message_to_evaa_user_sc_by_address(
        null,
        success_message_fee,
        user_version,
        null,
        sender_address,
        pack_supply_withdraw_success_message(
            query_id,
            supply_asset_id,
            repay_amount_principal + supply_amount_principal,
            withdraw_asset_id,
            borrow_amount_principal + reclaim_amount_principal,
            asset_config_collection,
            asset_dynamics_collection,
            subaccount_id,
        ),
        `sendmode::REGULAR`,
    );

    var log_data: dict = beginCell()
        .storeUint(`log::supply_withdraw_success`, 8)
        .storeSlice(owner_address)
        .storeSlice(sender_address)
        .storeSlice(recipient_address_of_withdraw)
        .storeUint(blockchain.now(), 32)
        .storeRef(beginCell().endCell())
        .storeRef(
            beginCell()
                .storeUint(supply_asset_id, 256)
                .storeUint(supply_amount - repay_remainings_present, 64)
                .storeInt(supply_new_principal, 64)
                .storeInt(new_total_supply_in, 64)
                .storeInt(new_total_borrow_in, 64)
                .storeUint(s_rate_in, 64)
                .storeUint(b_rate_in, 64)
                .endCell(),
        )
        .storeRef(
            beginCell()
                .storeUint(withdraw_asset_id, 256)
                .storeUint(withdraw_amount, 64)
                .storeInt(withdraw_new_principal, 64)
                .storeInt(new_total_supply_out, 64)
                .storeInt(new_total_borrow_out, 64)
                .storeUint(s_rate_out, 64)
                .storeUint(b_rate_out, 64)
                .endCell(),
        )
        .endCell();

    emit_log_simple(log_data);

    if (repay_remainings_present > 0) {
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

        var forward_ton_amount_for_repay_remainings: int = ton_amount_for_repay_remainings -
            `fee::jetton_transfer`;

        msg_value -= ton_amount_for_repay_remainings;

        send_asset_ext_with_specified_fee(
            owner_address,
            query_id,
            jw_address_hash,
            repay_remainings_present,
            ton_amount_for_repay_remainings,
            forward_ton_amount_for_repay_remainings,
            pack_supply_withdraw_satisfied_and_repay_remainings_message(query_id),
            `sendmode::REGULAR`,
        );
    }

    msg_value -= (calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
        `fee::unfinished_runtime_gas` +
        storage_fees());

    if ((repay_remainings_present > 0) & (supply_asset_id == `constants::ton_asset_id`)) {
        reserveToncoinsOnBalance(
            repay_remainings_present,
            `reserve::INCREASE_BY_ORIGINAL_BALANCE` | `reserve::NEGATE_AMOUNT`,
        );
    } else if (withdraw_asset_id == `constants::ton_asset_id`) {
        reserveToncoinsOnBalance(
            withdraw_amount,
            `reserve::INCREASE_BY_ORIGINAL_BALANCE` | `reserve::NEGATE_AMOUNT`,
        );
    } else {
        reserveToncoinsOnBalance(0, `reserve::INCREASE_BY_ORIGINAL_BALANCE`);
    }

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
    ) = `asset_config_collection:get_unpacked`(asset_config_collection, withdraw_asset_id);

    var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

    send_asset_ext(
        recipient_address_of_withdraw,
        query_id,
        jw_address_hash,
        withdraw_amount,
        forward_ton_amount,
        pack_supply_withdraw_excess_message_with_data(
            OP_SUPPLY_WITHDRAW_SUCCESS,
            query_id,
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

    return;
}

fun supply_withdraw_unsatisfied_handle_exception(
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
        owner_address: slice,
        supply_amount: int,
        supply_asset_id: int,
        ton_amount_for_repay_remainings: int,
        custom_response_payload: dict,
        subaccount_id: int,
    ) = parse_supply_withdraw_unsatisfied_message(in_msg_body);

    {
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

        var supply_withdraw_fail_fees: int = modest_fwd_fee_estimation(fwd_fee) +
            `fee::supply_withdraw_fail`;
        msg_value -= supply_withdraw_fail_fees;

        msg_value -= (calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
            `fee::unfinished_runtime_gas` +
            storage_fees());

        var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

        send_asset_ext(
            owner_address,
            query_id,
            jw_address_hash,
            supply_amount,
            forward_ton_amount,
            pack_supply_withdraw_excess_message_with_data(
                OP_SUPPLY_WITHDRAW_FAIL,
                query_id,
                custom_response_payload,
            ),
            `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
        );
    }

    return;
}

fun supply_withdraw_satisfied_handle_exception(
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
        owner_address: slice,
        supply_asset_id: int,
        supply_amount: int,
        supply_new_principal: int,
        repay_amount_principal: int,
        supply_amount_principal: int,
        withdraw_asset_id: int,
        withdraw_amount: int,
        recipient_address_of_withdraw: slice,
        withdraw_new_principal: int,
        borrow_amount_principal: int,
        reclaim_amount_principal: int,
        ton_amount_for_repay_remainings: int,
        custom_response_payload: dict,
        subaccount_id: int,
        return_repay_remainings_flag: int,
        custom_payload_saturation_flag: int,
    ) = parse_supply_withdraw_satisfied_message(in_msg_body);

    var user_version: int = `upgrade_config:user_code_version`(upgrade_config);

    var fail_message_fee: int = modest_fwd_fee_estimation(fwd_fee) + `fee::supply_withdraw_fail`;
    msg_value -= fail_message_fee;

    msg_value -= (calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
        `fee::unfinished_runtime_gas` +
        storage_fees());

    send_message_to_evaa_user_sc_by_address(
        null,
        fail_message_fee,
        user_version,
        null,
        sender_address,
        pack_supply_withdraw_fail_message(
            query_id,
            supply_asset_id,
            repay_amount_principal + supply_amount_principal,
            withdraw_asset_id,
            borrow_amount_principal + reclaim_amount_principal,
            subaccount_id,
        ),
        `sendmode::REGULAR`,
    );

    if (supply_asset_id == `constants::ton_asset_id`) {
        reserveToncoinsOnBalance(
            supply_amount,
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
    ) = `asset_config_collection:get_unpacked`(asset_config_collection, supply_asset_id);

    var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;

    send_asset_ext(
        owner_address,
        query_id,
        jw_address_hash,
        supply_amount,
        forward_ton_amount,
        pack_supply_withdraw_excess_message_with_data(
            OP_SUPPLY_WITHDRAW_FAIL,
            query_id,
            custom_response_payload,
        ),
        `sendmode::CARRY_ALL_BALANCE`,
    );
}

fun supply_withdraw_handle_pyth_error_response(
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
    ) = unpack_supply_withdraw_master_jetton(operation_body);

    var custom_response_payload: dict = beginCell().endCell();

    (
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        custom_response_payload,
        _,
        _,
        _,
    ) = parse_supply_withdraw_master_message(evaa_operation_slice, (-1));

    var custom_response_payload_open: slice = custom_response_payload!.beginParse();
    var custom_response_payload_extended: dict = custom_response_payload;

    if (!custom_response_payload_open.isEmpty()) {
        custom_response_payload_extended = beginCell()
            .storeSlice(initial_sender!)
            .storeRef(custom_response_payload!)
            .endCell();
    }

    msg_value -= (modest_fwd_fee_estimation(fwd_fee) + `fee::supply_withdraw_master` +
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
            .store_op_code(ERROR_PYTH_ERROR_ON_SUPPLY_WITHDRAW)
            .store_op_code(pyth_error_code)
            .storeRef(custom_response_payload_extended!)
            .endCell(),
        `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
    );
}

fun supply_withdraw_master_ton_pyth_handle_exception(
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
