import "../constants/op-codes"
import "../data/basic-types"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"

import "../external/ton"

fun unpack_supply_withdraw_master_jetton(operation_payload: slice): (
    slice,
    slice,
    int,
    int,
    slice,
) {
    var evaa_operation_cell: dict = operation_payload.loadRef();
    var master_jw_address: slice = operation_payload.loadMsgAddress();
    var jetton_amount: int = operation_payload.loadUint(64);
    var initial_sender: slice = operation_payload.loadMsgAddress();
    operation_payload.assertEnd();

    var (_, addr_hash) = master_jw_address.parseStdAddress();
    var evaa_operation_slice: slice = evaa_operation_cell!.beginParse();

    return (evaa_operation_slice, master_jw_address, addr_hash, jetton_amount, initial_sender);
}

fun parse_supply_withdraw_master_message(in_msg_body: slice, is_jetton: int): (
    int,
    int,
    int,
    slice,
    int,
    dict,
    int,
    dict,
    int,
    int,
    int,
) {
    var supply_data: slice = in_msg_body.loadRef()!.beginParse();
    var withdraw_data: slice = in_msg_body.loadRef()!.beginParse();
    var general_data: slice = in_msg_body.loadRef()!.beginParse();

    var supply_amount: int = 0;
    if (is_jetton == 0) {
        supply_amount = supply_data.load_amount();
    }

    var withdraw_amount: int = withdraw_data.load_amount();
    var withdraw_asset_id: int = withdraw_data.load_asset_id();
    var recipient_address_of_withdraw: slice = withdraw_data.loadMsgAddress();

    var include_user_code: int = general_data.load_bool_ext();
    var requested_ref_tokens: dict = general_data.loadDict();
    var ton_amount_for_repay_remainings: int = general_data.load_amount();
    var custom_response_payload: dict = general_data.loadRef();
    var subaccount_id: int = 0;
    var return_repay_remainings_flag: int = 0;
    var custom_payload_saturation_flag: int = 0;
    if (general_data.remainingBitsCount() == (16 + 2 + 2)) {
        subaccount_id = general_data.loadInt(16);
        return_repay_remainings_flag = general_data.load_bool_ext();
        custom_payload_saturation_flag = general_data.load_bool_ext();
    }

    in_msg_body.assertEnd();
    supply_data.assertEnd();
    withdraw_data.assertEnd();
    general_data.assertEnd();

    return (
        supply_amount,
        withdraw_amount,
        withdraw_asset_id,
        recipient_address_of_withdraw,
        include_user_code,
        requested_ref_tokens,
        ton_amount_for_repay_remainings,
        custom_response_payload,
        subaccount_id,
        return_repay_remainings_flag,
        custom_payload_saturation_flag,
    );
}

fun pack_supply_withdraw_user_message(
    query_id: int,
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
): dict {
    var supply_data: dict = beginCell()
        .store_amount(supply_amount)
        .store_asset_id(supply_asset_id)
        .endCell();

    var withdraw_data: dict = beginCell()
        .store_amount(withdraw_amount)
        .store_asset_id(withdraw_asset_id)
        .storeSlice(recipient_address_of_withdraw)
        .storeDict(prices_packed)
        .endCell();

    var general_data: dict = beginCell()
        .storeDict(asset_config_collection)
        .storeDict(asset_dynamics_collection)
        .store_amount(ton_amount_for_repay_remainings)
        .storeRef(custom_response_payload!)
        .storeInt(subaccount_id, 16)
        .storeInt(return_repay_remainings_flag, 2)
        .storeInt(custom_payload_saturation_flag, 2)
        .endCell();

    var msg_body: dict = beginCell()
        .store_op_code(OP_SUPPLY_WITHDRAW_USER)
        .store_query_id(query_id)
        .storeRef(supply_data!)
        .storeRef(withdraw_data!)
        .storeRef(general_data!)
        .endCell();

    return msg_body;
}

fun parse_supply_withdraw_user_message(in_msg_body: slice): (
    int,
    int,
    int,
    int,
    slice,
    dict,
    dict,
    dict,
    int,
    dict,
    int,
    int,
    int,
) {
    var supply_data: slice = in_msg_body.loadRef()!.beginParse();
    var withdraw_data: slice = in_msg_body.loadRef()!.beginParse();
    var general_data: slice = in_msg_body.loadRef()!.beginParse();

    var supply_amount: int = supply_data.load_amount();
    var supply_asset_id: int = supply_data.load_asset_id();

    var withdraw_amount: int = withdraw_data.load_amount();
    var withdraw_asset_id: int = withdraw_data.load_asset_id();
    var recipient_address_of_withdraw: slice = withdraw_data.loadMsgAddress();
    var prices_with_signature_packed: dict = withdraw_data.loadDict();

    var asset_config_collection: dict = general_data.loadDict();
    var asset_dynamics_collection: dict = general_data.loadDict();
    var ton_amount_for_repay_remainings: int = general_data.load_amount();
    var custom_response_payload: dict = general_data.loadRef();
    var subaccount_id: int = general_data.loadInt(16);
    var return_repay_remainings_flag: int = general_data.load_bool_ext();
    var custom_payload_saturation_flag: int = general_data.load_bool_ext();

    in_msg_body.assertEnd();
    supply_data.assertEnd();
    withdraw_data.assertEnd();
    general_data.assertEnd();

    return (
        supply_amount,
        supply_asset_id,
        withdraw_amount,
        withdraw_asset_id,
        recipient_address_of_withdraw,
        prices_with_signature_packed,
        asset_config_collection,
        asset_dynamics_collection,
        ton_amount_for_repay_remainings,
        custom_response_payload,
        subaccount_id,
        return_repay_remainings_flag,
        custom_payload_saturation_flag,
    );
}

fun pack_supply_withdraw_satisfied_message(
    query_id: int,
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
): dict {
    var supply_data: dict = beginCell()
        .storeSlice(owner_address)
        .store_amount(supply_amount)
        .store_asset_id(supply_asset_id)
        .store_principal(supply_new_principal)
        .store_principal(repay_amount_principal)
        .store_principal(supply_amount_principal)
        .endCell();

    var withdraw_data: dict = beginCell()
        .store_amount(withdraw_amount)
        .store_asset_id(withdraw_asset_id)
        .storeSlice(recipient_address_of_withdraw)
        .store_principal(withdraw_new_principal)
        .store_principal(borrow_amount_principal)
        .store_principal(reclaim_amount_principal)
        .endCell();

    var general_data: dict = beginCell()
        .store_amount(ton_amount_for_repay_remainings)
        .storeRef(custom_response_payload!)
        .storeInt(subaccount_id, 16)
        .storeInt(return_repay_remainings_flag, 2)
        .storeInt(custom_payload_saturation_flag, 2)
        .endCell();

    var msg_body: dict = beginCell()
        .store_op_code(OP_SUPPLY_WITHDRAW_SATISFIED)
        .store_query_id(query_id)
        .storeRef(supply_data!)
        .storeRef(withdraw_data!)
        .storeRef(general_data!)
        .endCell();

    return msg_body;
}

fun parse_supply_withdraw_satisfied_message(in_msg_body: slice): (
    slice,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    slice,
    int,
    int,
    int,
    int,
    dict,
    int,
    int,
    int,
) {
    var supply_data: slice = in_msg_body.loadRef()!.beginParse();
    var withdraw_data: slice = in_msg_body.loadRef()!.beginParse();
    var general_data: slice = in_msg_body.loadRef()!.beginParse();

    var owner_address: slice = supply_data.loadMsgAddress();
    var supply_amount: int = supply_data.load_amount();
    var supply_asset_id: int = supply_data.load_asset_id();
    var supply_new_principal: int = supply_data.load_principal();
    var repay_amount_principal: int = supply_data.load_principal();
    var supply_amount_principal: int = supply_data.load_principal();

    var withdraw_amount: int = withdraw_data.load_amount();
    var withdraw_asset_id: int = withdraw_data.load_asset_id();
    var recipient_address_of_withdraw: slice = withdraw_data.loadMsgAddress();
    var withdraw_new_principal: int = withdraw_data.load_principal();
    var borrow_amount_principal: int = withdraw_data.load_principal();
    var reclaim_amount_principal: int = withdraw_data.load_principal();

    var ton_amount_for_repay_remainings: int = general_data.load_amount();
    var custom_response_payload: dict = general_data.loadRef();
    var subaccount_id: int = general_data.loadInt(16);
    var return_repay_remainings_flag: int = general_data.load_bool_ext();
    var custom_payload_saturation_flag: int = general_data.load_bool_ext();

    in_msg_body.assertEnd();
    supply_data.assertEnd();
    withdraw_data.assertEnd();
    general_data.assertEnd();

    return (
        owner_address,
        supply_amount,
        supply_asset_id,
        supply_new_principal,
        repay_amount_principal,
        supply_amount_principal,
        withdraw_amount,
        withdraw_asset_id,
        recipient_address_of_withdraw,
        withdraw_new_principal,
        borrow_amount_principal,
        reclaim_amount_principal,
        ton_amount_for_repay_remainings,
        custom_response_payload,
        subaccount_id,
        return_repay_remainings_flag,
        custom_payload_saturation_flag,
    );
}

fun pack_supply_withdraw_unsatisfied_message(
    query_id: int,
    owner_address: slice,
    supply_asset_id: int,
    supply_amount: int,
    ton_amount_for_repay_remainings: int,
    custom_response_payload: dict,
    subaccount_id: int,
): dict {
    var supply_data: dict = beginCell()
        .storeSlice(owner_address)
        .store_amount(supply_amount)
        .store_asset_id(supply_asset_id)
        .endCell();

    var withdraw_data: dict = beginCell().endCell();

    var general_data: dict = beginCell()
        .store_amount(ton_amount_for_repay_remainings)
        .storeRef(custom_response_payload!)
        .storeInt(subaccount_id, 16)
        .endCell();

    var msg_body: dict = beginCell()
        .store_op_code(OP_SUPPLY_WITHDRAW_UNSATISFIED)
        .store_query_id(query_id)
        .storeRef(supply_data!)
        .storeRef(withdraw_data!)
        .storeRef(general_data!)
        .endCell();

    return msg_body;
}

fun parse_supply_withdraw_unsatisfied_message(in_msg_body: slice): (
    slice,
    int,
    int,
    int,
    dict,
    int,
) {
    var supply_data: slice = in_msg_body.loadRef()!.beginParse();
    var withdraw_data: slice = in_msg_body.loadRef()!.beginParse();
    var general_data: slice = in_msg_body.loadRef()!.beginParse();

    var owner_address: slice = supply_data.loadMsgAddress();
    var supply_amount: int = supply_data.load_amount();
    var supply_asset_id: int = supply_data.load_asset_id();

    var ton_amount_for_repay_remainings: int = general_data.load_amount();
    var custom_response_payload: dict = general_data.loadRef();
    var subaccount_id: int = general_data.loadInt(16);

    in_msg_body.assertEnd();
    supply_data.assertEnd();
    withdraw_data.assertEnd();
    general_data.assertEnd();

    return (
        owner_address,
        supply_amount,
        supply_asset_id,
        ton_amount_for_repay_remainings,
        custom_response_payload,
        subaccount_id,
    );
}

fun pack_supply_withdraw_fail_message(
    query_id: int,
    supply_asset_id: int,
    supply_principal_amount: int,
    withdraw_asset_id: int,
    withdraw_principal_amount: int,
    subaccount_id: int,
): builder {
    var supply_data: dict = beginCell()
        .store_asset_id(supply_asset_id)
        .store_amount(supply_principal_amount)
        .endCell();

    var withdraw_data: dict = beginCell()
        .store_asset_id(withdraw_asset_id)
        .store_amount(withdraw_principal_amount)
        .endCell();

    var general_data: dict = beginCell().storeInt(subaccount_id, 16).endCell();

    var msg_body: builder = beginCell()
        .store_op_code(OP_SUPPLY_WITHDRAW_FAIL)
        .store_query_id(query_id)
        .storeRef(supply_data!)
        .storeRef(withdraw_data!)
        .storeRef(general_data!);

    return msg_body;
}

fun parse_supply_withdraw_fail_message(in_msg_body: slice): (int, int, int, int, int) {
    var supply_data: slice = in_msg_body.loadRef()!.beginParse();
    var withdraw_data: slice = in_msg_body.loadRef()!.beginParse();
    var general_data: slice = in_msg_body.loadRef()!.beginParse();

    var supply_asset_id: int = supply_data.load_asset_id();
    var supply_principal_amount: int = supply_data.load_principal();

    var withdraw_asset_id: int = withdraw_data.load_asset_id();
    var withdraw_principal_amount: int = withdraw_data.load_principal();

    var subaccount_id: int = general_data.loadInt(16);

    in_msg_body.assertEnd();
    supply_data.assertEnd();
    withdraw_data.assertEnd();
    general_data.assertEnd();

    return (
        supply_asset_id,
        supply_principal_amount,
        withdraw_asset_id,
        withdraw_principal_amount,
        subaccount_id,
    );
}

fun pack_supply_withdraw_success_message(
    query_id: int,
    supply_asset_id: int,
    supply_principal_amount: int,
    withdraw_asset_id: int,
    withdraw_principal_amount: int,
    asset_config_collection: dict,
    asset_dynamics_collection: dict,
    subaccount_id: int,
): builder {
    var supply_data: dict = beginCell()
        .store_asset_id(supply_asset_id)
        .store_amount(supply_principal_amount)
        .endCell();

    var withdraw_data: dict = beginCell()
        .store_asset_id(withdraw_asset_id)
        .store_amount(withdraw_principal_amount)
        .endCell();

    var general_data: dict = beginCell()
        .storeDict(asset_config_collection)
        .storeDict(asset_dynamics_collection)
        .storeInt(subaccount_id, 16)
        .endCell();

    var msg_body: builder = beginCell()
        .store_op_code(OP_SUPPLY_WITHDRAW_SUCCESS)
        .store_query_id(query_id)
        .storeRef(supply_data!)
        .storeRef(withdraw_data!)
        .storeRef(general_data!);

    return msg_body;
}

fun parse_supply_withdraw_success_message(in_msg_body: slice): (
    int,
    int,
    int,
    int,
    dict,
    dict,
    int,
) {
    var supply_data: slice = in_msg_body.loadRef()!.beginParse();
    var withdraw_data: slice = in_msg_body.loadRef()!.beginParse();
    var general_data: slice = in_msg_body.loadRef()!.beginParse();

    var supply_asset_id: int = supply_data.load_asset_id();
    var supply_principal_amount: int = supply_data.load_amount();

    var withdraw_asset_id: int = withdraw_data.load_asset_id();
    var withdraw_principal_amount: int = withdraw_data.load_amount();

    var asset_config_collection: dict = general_data.loadDict();
    var asset_dynamics_collection: dict = general_data.loadDict();
    var subaccount_id: int = general_data.loadInt(16);

    in_msg_body.assertEnd();
    supply_data.assertEnd();
    withdraw_data.assertEnd();
    general_data.assertEnd();

    return (
        supply_asset_id,
        supply_principal_amount,
        withdraw_asset_id,
        withdraw_principal_amount,
        asset_config_collection,
        asset_dynamics_collection,
        subaccount_id,
    );
}

fun pack_supply_withdraw_excess_message(op_code: int, query_id: int): dict {
    return beginCell().store_op_code(op_code).store_query_id(query_id).endCell();
}

fun pack_supply_withdraw_excess_message_with_data(
    op_code: int,
    query_id: int,
    custom_response_payload: dict,
): dict {
    return beginCell()
        .store_op_code(op_code)
        .store_query_id(query_id)
        .storeRef(custom_response_payload!)
        .endCell();
}

fun pack_supply_withdraw_satisfied_and_repay_remainings_message(query_id: int): dict {
    return beginCell()
        .store_op_code(OP_SUPPLY_WITHDRAW_SATISFIED_AND_REPAY_REMAININGS)
        .store_query_id(query_id)
        .endCell();
}
