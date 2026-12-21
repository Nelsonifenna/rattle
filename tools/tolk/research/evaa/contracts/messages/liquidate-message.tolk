import "../constants/errors"
import "../constants/op-codes"
import "../data/basic-types"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"

import "../external/ton"

fun parse_liquidate_master_message(cs: slice): (
    slice,
    int,
    int,
    int,
    int,
    dict,
    dict,
    int,
    slice?,
    int,
) {
    var borrower_address: slice = cs.loadMsgAddress();
    var collateral_asset_id: int = cs.load_asset_id();
    var min_collateral_amount: int = cs.load_amount();
    var include_user_code: int = cs.load_bool_ext();
    var liquidate_incoming_amount: int = cs.load_amount();
    var requested_ref_tokens: dict = cs.loadDict();
    var response_payload_packed: dict = cs.loadRef();
    var response_payload_unpacked: slice = response_payload_packed!.beginParse();
    var custom_response_payload: dict = response_payload_unpacked.loadRef();

    var subaccount_id: int = 0;
    var custom_payload_recipient: slice? = null;
    var custom_payload_saturation_flag: int = 0;
    if (response_payload_unpacked.remainingBitsCount() == (16 + 267 + 2)) {
        subaccount_id = response_payload_unpacked.loadInt(16);
        custom_payload_recipient = response_payload_unpacked.loadMsgAddress();
        custom_payload_saturation_flag = response_payload_unpacked.load_bool_ext();
    }
    cs.assertEnd();

    return (
        borrower_address,
        collateral_asset_id,
        min_collateral_amount,
        liquidate_incoming_amount,
        include_user_code,
        requested_ref_tokens,
        custom_response_payload,
        subaccount_id,
        custom_payload_recipient,
        custom_payload_saturation_flag,
    );
}

fun unpack_liquidate_master_jetton(operation_payload: slice): (slice, slice, int, int, slice) {
    var evaa_operation_cell: dict = operation_payload.loadRef();
    var master_jw_address: slice = operation_payload.loadMsgAddress();
    var jetton_amount: int = operation_payload.loadUint(64);
    var initial_sender: slice = operation_payload.loadMsgAddress();
    operation_payload.assertEnd();

    var (_, addr_hash) = master_jw_address.parseStdAddress();
    var evaa_operation_slice: slice = evaa_operation_cell!.beginParse();

    return (evaa_operation_slice, master_jw_address, addr_hash, jetton_amount, initial_sender);
}

fun pack_liquidate_user_message(
    query_id: int,
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    collateral_asset_id: int,
    min_collateral_amount: int,
    liquidator_address: slice,
    transferred_asset_id: int,
    transfered_amount: int,
    custom_response_payload: dict,
    prices_packed: dict,
    subaccount_id: int,
    custom_payload_recipient: slice?,
    custom_payload_saturation_flag: int,
): dict {
    return beginCell()
        .store_op_code(OP_LIQUIDATE_USER)
        .store_query_id(query_id)
        .storeDict(asset_config_collection)
        .storeDict(asset_dynamics_collection)
        .storeRef(
            beginCell()
                .storeRef(prices_packed!)
                .store_asset_id(collateral_asset_id)
                .store_amount(min_collateral_amount)
                .storeSlice(liquidator_address)
                .store_asset_id(transferred_asset_id)
                .store_amount(transfered_amount)
                .storeRef(custom_response_payload!)
                .storeInt(subaccount_id, 16)
                .storeRef(
                    beginCell()
                        .storeSlice(custom_payload_recipient!)
                        .storeInt(custom_payload_saturation_flag, 2)
                        .endCell(),
                )
                .endCell(),
        )
        .endCell();
}

fun parse_liquidate_user_message(cs: slice): (
    dict,
    dict,
    dict,
    int,
    int,
    slice,
    int,
    int,
    dict,
    int,
    slice,
    int,
) {
    var asset_config_collection: dict = cs.loadDict();
    var asset_dynamics_collection: dict = cs.loadDict();
    cs = cs.preloadRef()!.beginParse();
    var prices_packed: dict = cs.loadRef();
    var collateral_asset_id: int = cs.load_asset_id();
    var min_collateral_amount: int = cs.load_amount();
    var liquidator_address: slice = cs.loadMsgAddress();
    var transferred_asset_id: int = cs.load_asset_id();
    var transfered_amount: int = cs.load_amount();
    var custom_response_payload: dict = cs.loadRef();
    var subaccount_id: int = cs.loadInt(16);
    cs = cs.preloadRef()!.beginParse();
    var custom_payload_recipient: slice = cs.loadMsgAddress();
    var custom_payload_saturation_flag: int = cs.load_bool_ext();
    return (
        asset_config_collection,
        asset_dynamics_collection,
        prices_packed,
        collateral_asset_id,
        min_collateral_amount,
        liquidator_address,
        transferred_asset_id,
        transfered_amount,
        custom_response_payload,
        subaccount_id,
        custom_payload_recipient,
        custom_payload_saturation_flag,
    );
}

fun build_master_liquidating_too_much_error(query_id: int, max_allowed_liquidation: int): builder {
    return beginCell()
        .store_op_code(ERROR_MASTER_LIQUIDATING_TOO_MUCH)
        .store_query_id(query_id)
        .store_amount(max_allowed_liquidation);
}

fun build_user_withdraw_in_progress_error(query_id: int): builder {
    return beginCell().store_op_code(ERROR_USER_WITHDRAW_IN_PROGRESS).store_query_id(query_id);
}

fun build_not_liquidatable_error(query_id: int): builder {
    return beginCell().store_op_code(ERROR_NOT_LIQUIDATABLE).store_query_id(query_id);
}

fun build_execution_crashed_error(query_id: int): builder {
    return beginCell().store_op_code(ERROR_LIQUIDATION_EXECUTION_CRASHED).store_query_id(query_id);
}

fun build_min_collateral_not_satisfied_error(query_id: int, collateral_amount: int): builder {
    if (collateral_amount < 0) {
        collateral_amount = 0;
    }
    return beginCell()
        .store_op_code(ERROR_MIN_COLLATERAL_NOT_SATISFIED)
        .store_query_id(query_id)
        .store_amount(collateral_amount);
}

fun build_user_not_enough_collateral_error(query_id: int, collateral_present: int): builder {
    return beginCell()
        .store_op_code(ERROR_USER_NOT_ENOUGH_COLLATERAL)
        .store_query_id(query_id)
        .store_amount(collateral_present);
}

fun build_user_liquidating_too_much_error(query_id: int, max_not_too_much: int): builder {
    return beginCell()
        .store_op_code(ERROR_USER_LIQUIDATING_TOO_MUCH)
        .store_query_id(query_id)
        .store_amount(max_not_too_much);
}

fun build_master_not_enough_liquidity_error(query_id: int, available_liquidity: int): builder {
    return beginCell()
        .store_op_code(ERROR_MASTER_NOT_ENOUGH_LIQUIDITY)
        .store_query_id(query_id)
        .store_amount(available_liquidity);
}

fun build_liquidation_prices_missing(query_id: int): builder {
    return beginCell().store_op_code(ERROR_LIQUIDATION_PRICES_MISSING).store_query_id(query_id);
}

fun pack_liquidate_unsatisfied_message(
    query_id: int,
    owner_address: slice,
    liquidator_address: slice,
    transferred_asset_id: int,
    transfered_amount: int,
    collateral_asset_id: int,
    min_collateral_amount: int,
    custom_response_payload: dict,
    subaccount_id: int,
    error: builder,
): dict {
    return beginCell()
        .store_op_code(OP_LIQUIDATE_UNSATISFIED)
        .store_query_id(query_id)
        .storeSlice(owner_address)
        .storeSlice(liquidator_address)
        .store_asset_id(transferred_asset_id)
        .storeRef(
            beginCell()
                .store_amount(transfered_amount)
                .store_asset_id(collateral_asset_id)
                .store_amount(min_collateral_amount)
                .storeRef(custom_response_payload!)
                .storeInt(subaccount_id, 16)
                .storeBuilder(error)
                .endCell(),
        )
        .endCell();
}

fun parse_liquidate_unsatisfied_message(cs: slice): (
    slice,
    slice,
    int,
    int,
    int,
    int,
    dict,
    int,
    slice,
) {
    var owner_address: slice = cs.loadMsgAddress();
    var liquidator_address: slice = cs.loadMsgAddress();
    var transferred_asset_id: int = cs.load_asset_id();
    cs = cs.preloadRef()!.beginParse();
    var transfered_amount: int = cs.load_amount();
    var collateral_asset_id: int = cs.load_asset_id();
    var min_collateral_amount: int = cs.load_amount();
    var custom_response_payload: dict = cs.loadRef();
    var subaccount_id: int = cs.loadInt(16);
    var error: slice = cs;
    return (
        owner_address,
        liquidator_address,
        transferred_asset_id,
        transfered_amount,
        collateral_asset_id,
        min_collateral_amount,
        custom_response_payload,
        subaccount_id,
        error,
    );
}

fun pack_liquidate_satisfied_message(
    query_id: int,
    owner_address: slice,
    liquidator_address: slice,
    transferred_asset_id: int,
    delta_loan_principal: int,
    liquidatable_amount: int,
    protocol_gift: int,
    new_user_loan_principal: int,
    collateral_asset_id: int,
    delta_collateral_principal: int,
    collateral_reward: int,
    min_collateral_amount: int,
    new_user_collateral_principal: int,
    custom_response_payload: dict,
    subaccount_id: int,
    custom_payload_recipient: slice?,
    custom_payload_saturation_flag: int,
): dict {
    return beginCell()
        .store_op_code(OP_LIQUIDATE_SATISFIED)
        .store_query_id(query_id)
        .storeSlice(owner_address)
        .storeSlice(liquidator_address)
        .store_asset_id(transferred_asset_id)
        .storeRef(
            beginCell()
                .store_principal(delta_loan_principal)
                .store_amount(liquidatable_amount)
                .store_amount(protocol_gift)
                .store_principal(new_user_loan_principal)
                .store_asset_id(collateral_asset_id)
                .store_principal(delta_collateral_principal)
                .store_amount(collateral_reward)
                .store_amount(min_collateral_amount)
                .store_principal(new_user_collateral_principal)
                .storeRef(custom_response_payload!)
                .storeInt(subaccount_id, 16)
                .storeRef(
                    beginCell()
                        .storeSlice(custom_payload_recipient!)
                        .storeInt(custom_payload_saturation_flag, 2)
                        .endCell(),
                )
                .endCell(),
        )
        .endCell();
}

fun parse_liquidate_satisfied_message(cs: slice): (
    slice,
    slice,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    dict,
    int,
    slice,
    int,
) {
    var owner_address: slice = cs.loadMsgAddress();
    var liquidator_address: slice = cs.loadMsgAddress();
    var transferred_asset_id: int = cs.load_asset_id();

    var cs1: slice = cs.loadRef()!.beginParse();
    var delta_loan_principal: int = cs1.load_principal();
    var liquidatable_amount: int = cs1.load_amount();
    var protocol_gift: int = cs1.load_amount();
    var new_user_loan_principal: int = cs1.load_principal();
    var collateral_asset_id: int = cs1.load_asset_id();
    var delta_collateral_principal: int = cs1.load_principal();
    var collateral_reward: int = cs1.load_amount();
    var min_collateral_amount: int = cs1.load_amount();
    var new_user_collateral_principal: int = cs1.load_principal();
    var custom_response_payload: dict = cs1.loadRef();
    var subaccount_id: int = cs1.loadInt(16);

    var cs2: slice = cs1.loadRef()!.beginParse();
    var custom_payload_recipient: slice = cs2.loadMsgAddress();
    var custom_payload_saturation_flag: int = cs2.load_bool_ext();

    return (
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
    );
}

fun pack_liquidate_success_message(
    query_id: int,
    transferred_asset_id: int,
    delta_loan_principal: int,
    loan_tracking_supply_index: int,
    loan_tracking_borrow_index: int,
    collateral_asset_id: int,
    delta_collateral_principal: int,
    collateral_tracking_supply_index: int,
    collateral_tracking_borrow_index: int,
    subaccount_id: int,
): builder {
    var res: builder = beginCell()
        .store_op_code(OP_LIQUIDATE_SUCCESS)
        .store_query_id(query_id)
        .store_asset_id(transferred_asset_id)
        .store_principal(delta_loan_principal)
        .store_tracking_index(loan_tracking_supply_index)
        .store_tracking_index(loan_tracking_borrow_index)
        .store_asset_id(collateral_asset_id)
        .store_principal(delta_collateral_principal)
        .store_tracking_index(collateral_tracking_supply_index)
        .store_tracking_index(collateral_tracking_borrow_index)
        .storeInt(subaccount_id, 16);
    return res;
}

fun parse_liquidate_success_message(cs: slice): (
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
) {
    var transferred_asset_id: int = cs.load_asset_id();
    var delta_loan_principal: int = cs.load_principal();
    var loan_tracking_supply_index: int = cs.load_tracking_index();
    var loan_tracking_borrow_index: int = cs.load_tracking_index();
    var collateral_asset_id: int = cs.load_asset_id();
    var delta_collateral_principal: int = cs.load_principal();
    var collateral_tracking_supply_index: int = cs.load_tracking_index();
    var collateral_tracking_borrow_index: int = cs.load_tracking_index();
    var subaccount_id: int = cs.loadInt(16);

    return (
        transferred_asset_id,
        delta_loan_principal,
        loan_tracking_supply_index,
        loan_tracking_borrow_index,
        collateral_asset_id,
        delta_collateral_principal,
        collateral_tracking_supply_index,
        collateral_tracking_borrow_index,
        subaccount_id,
    );
}

fun pack_liquidate_fail_message(
    query_id: int,
    transferred_asset_id: int,
    delta_loan_principal: int,
    collateral_asset_id: int,
    delta_collateral_principal: int,
    subaccount_id: int,
): builder {
    return beginCell()
        .store_op_code(OP_LIQUIDATE_FAIL)
        .store_query_id(query_id)
        .store_asset_id(transferred_asset_id)
        .store_principal(delta_loan_principal)
        .store_asset_id(collateral_asset_id)
        .store_principal(delta_collateral_principal)
        .storeInt(subaccount_id, 16);
}

fun parse_liquidate_fail_message(cs: slice): (int, int, int, int, int) {
    return (
        cs.load_asset_id(),
        cs.load_principal(),
        cs.load_asset_id(),
        cs.load_principal(),
        cs.loadInt(16),
    );
}

fun pack_liquidation_fail_report_message(error: builder, custom_response_payload: dict): dict {
    return error.storeRef(custom_response_payload!).endCell();
}

fun pack_liquidation_success_report_message(
    query_id: int,
    transferred_asset_id: int,
    transferred_amount: int,
    collateral_asset_id: int,
    collateral_reward: int,
    custom_response_payload: dict,
): dict {
    return beginCell()
        .store_op_code(OP_LIQUIDATE_SUCCESS_REPORT)
        .store_query_id(query_id)
        .store_asset_id(transferred_asset_id)
        .store_amount(transferred_amount)
        .store_asset_id(collateral_asset_id)
        .store_amount(collateral_reward)
        .storeRef(custom_response_payload!)
        .endCell();
}

fun pack_liquidate_excess_message(): dict {
    return beginCell().store_op_code(0).storeSlice("EVAA liquidation.".literalSlice()).endCell();
}

fun pack_liquidate_fail_excess_message(): dict {
    return beginCell()
        .store_op_code(0)
        .storeSlice("EVAA liquidation fail.".literalSlice())
        .endCell();
}

fun unpack_prices_data_args(prices_data: dict): (dict, dict, int, int, int) {
    var prices_slice: slice = prices_data!.beginParse();
    prices_data = prices_slice.loadRef();
    var target_feeds: dict = prices_slice.loadRef();
    var min_publish_gap: int = prices_slice.loadUint(64);
    var max_staleness: int = prices_slice.loadUint(64);

    var feeds_len: int = target_feeds!.beginParse().preloadUint(8);
    prices_slice.assertEnd();

    return (prices_data, target_feeds, feeds_len, min_publish_gap, max_staleness);
}
