import "../constants/op-codes"
import "../data/basic-types"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"

import "../external/ton"

fun parse_master_supply_ton_message(cs: slice): (
    int,
    int,
    slice,
    dict,
    int,
    int,
    slice?,
    int,
) {
    var include_user_code: int = cs.load_bool_ext();
    var supply_amount: int = cs.load_amount();
    var recipient_address: slice = cs.loadMsgAddress();
    var custom_response_payload: dict = cs.loadRef();

    var subaccount_id: int = 0;
    var return_repay_remainings_flag: int = 0;
    var custom_payload_recipient: slice? = null;
    var custom_payload_saturation_flag: int = 0;
    if (cs.remainingBitsCount() == (16 + 2 + 267 + 2)) {
        subaccount_id = cs.loadInt(16);
        return_repay_remainings_flag = cs.load_bool_ext();
        custom_payload_recipient = cs.loadMsgAddress();
        custom_payload_saturation_flag = cs.load_bool_ext();
    }

    cs.assertEnd();

    return (
        include_user_code,
        supply_amount,
        recipient_address,
        custom_response_payload,
        subaccount_id,
        return_repay_remainings_flag,
        custom_payload_recipient,
        custom_payload_saturation_flag,
    );
}

fun parse_master_supply_jetton_message(cs: slice): (
    int,
    slice,
    dict,
    int,
    int,
    slice?,
    int,
) {
    var include_user_code: int = cs.load_bool_ext();
    var recipient_address: slice = cs.loadMsgAddress();
    var custom_response_payload: dict = cs.loadRef();

    var subaccount_id: int = 0;
    var return_repay_remainings_flag: int = 0;
    var custom_payload_recipient: slice? = null;
    var custom_payload_saturation_flag: int = 0;
    if (cs.remainingBitsCount() == (16 + 2 + 267 + 2)) {
        subaccount_id = cs.loadInt(16);
        return_repay_remainings_flag = cs.load_bool_ext();
        custom_payload_recipient = cs.loadMsgAddress();
        custom_payload_saturation_flag = cs.load_bool_ext();
    }

    cs.assertEnd();

    return (
        include_user_code,
        recipient_address,
        custom_response_payload,
        subaccount_id,
        return_repay_remainings_flag,
        custom_payload_recipient,
        custom_payload_saturation_flag,
    );
}

fun pack_supply_user_message(
    query_id: int,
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
    initial_sender: slice?,
): dict {
    return beginCell()
        .store_op_code(OP_SUPPLY_USER)
        .store_query_id(query_id)
        .store_asset_id(asset_id)
        .store_amount(supply_amount_current)
        .store_sb_rate(s_rate)
        .store_sb_rate(b_rate)
        .storeUint(dust, 64)
        .storeUint(max_token_amount, 64)
        .store_principal(total_supply)
        .store_principal(total_borrow)
        .store_tracking_index(tracking_supply_index)
        .store_tracking_index(tracking_borrow_index)
        .storeRef(custom_response_payload!)
        .storeRef(
            beginCell()
                .storeInt(subaccount_id, 16)
                .storeInt(return_repay_remainings_flag, 2)
                .storeSlice(custom_payload_recipient!)
                .storeInt(custom_payload_saturation_flag, 2)
                .storeSlice(initial_sender!)
                .endCell(),
        )
        .endCell();
}

fun parse_supply_user_message(cs: slice): (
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
    int,
    slice,
    int,
    slice,
) {
    var asset_id: int = cs.load_asset_id();
    var supply_amount_current: int = cs.load_amount();
    var s_rate: int = cs.load_sb_rate();
    var b_rate: int = cs.load_sb_rate();
    var dust: int = cs.loadUint(64);
    var max_token_amount: int = cs.loadUint(64);
    var total_supply: int = cs.load_principal();
    var total_borrow: int = cs.load_principal();
    var tracking_supply_index: int = cs.load_tracking_index();
    var tracking_borrow_index: int = cs.load_tracking_index();
    var custom_response_payload: dict = cs.loadRef();

    cs = cs.preloadRef()!.beginParse();
    var subaccount_id: int = cs.loadInt(16);
    var return_repay_remainings_flag: int = cs.load_bool_ext();

    var custom_payload_recipient: slice = cs.loadMsgAddress();
    var custom_payload_saturation_flag: int = cs.load_bool_ext();
    var initial_sender: slice = cs.loadMsgAddress();

    return (
        asset_id,
        supply_amount_current,
        s_rate,
        b_rate,
        dust,
        max_token_amount,
        total_supply,
        total_borrow,
        tracking_supply_index,
        tracking_borrow_index,
        custom_response_payload,
        subaccount_id,
        return_repay_remainings_flag,
        custom_payload_recipient,
        custom_payload_saturation_flag,
        initial_sender,
    );
}

fun pack_supply_success_message(
    query_id: int,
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
): dict {
    return beginCell()
        .store_op_code(OP_SUPPLY_SUCCESS)
        .store_query_id(query_id)
        .storeSlice(owner_address)
        .store_asset_id(asset_id)
        .store_amount(amount_supplied)
        .store_principal(user_new_principal)
        .store_principal(repay_amount_principal)
        .store_principal(supply_amount_principal)
        .storeRef(custom_response_payload!)
        .storeInt(subaccount_id, 16)
        .storeInt(return_repay_remainings_flag, 2)
        .storeRef(beginCell().storeSlice(custom_payload_recipient!).endCell())
        .storeInt(custom_payload_saturation_flag, 2)
        .endCell();
}

fun parse_supply_success_message(cs: slice): (
    slice,
    int,
    int,
    int,
    int,
    int,
    dict,
    int,
    int,
    slice,
    int,
) {
    return (
        cs.loadMsgAddress(),
        cs.load_asset_id(),
        cs.load_amount(),
        cs.load_principal(),
        cs.load_principal(),
        cs.load_principal(),
        cs.loadRef(),
        cs.loadInt(16),
        cs.load_bool_ext(),
        cs.loadRef()!.beginParse(),
        cs.load_bool_ext(),
    );
}

fun pack_supply_fail_message(
    query_id: int,
    owner_address: slice,
    asset_id: int,
    amount: int,
    custom_response_payload: dict,
    subaccount_id: int,
    return_repay_remainings_flag: int,
    initial_sender: slice?,
): dict {
    return beginCell()
        .store_op_code(OP_SUPPLY_FAIL)
        .store_query_id(query_id)
        .storeSlice(owner_address)
        .store_asset_id(asset_id)
        .store_amount(amount)
        .storeRef(custom_response_payload!)
        .storeInt(subaccount_id, 16)
        .storeInt(return_repay_remainings_flag, 2)
        .storeRef(beginCell().storeSlice(initial_sender!).endCell())
        .endCell();
}

fun parse_supply_fail_message(cs: slice): (
    slice,
    int,
    int,
    dict,
    int,
    int,
    slice,
) {
    return (
        cs.loadMsgAddress(),
        cs.load_asset_id(),
        cs.load_amount(),
        cs.loadRef(),
        cs.loadInt(16),
        cs.load_bool_ext(),
        cs.loadRef()!.beginParse(),
    );
}

fun pack_supply_excess_message_with_data(query_id: int, custom_response_payload: dict): dict {
    return beginCell()
        .store_op_code(OP_SUPPLY_EXCESS)
        .store_query_id(query_id)
        .storeRef(custom_response_payload!)
        .endCell();
}

fun pack_supply_fail_message_with_data(query_id: int, custom_response_payload: dict): dict {
    return beginCell()
        .store_op_code(OP_SUPPLY_FAIL_EXCESS)
        .store_query_id(query_id)
        .storeRef(custom_response_payload!)
        .endCell();
}

fun pack_supply_success_excess_message(): dict {
    return beginCell().store_op_code(0).storeSlice("EVAA supply.".literalSlice()).endCell();
}

fun pack_supply_success_and_repay_remainings_message(): dict {
    return beginCell()
        .store_op_code(0)
        .storeSlice("EVAA supply and Return Repay Remainings.".literalSlice())
        .endCell();
}

fun pack_supply_excess_and_repay_remainings_message_with_data(
    query_id: int,
    custom_response_payload: dict,
): dict {
    return beginCell()
        .store_op_code(OP_SUPPLY_SUCCESS_AND_REPAY_REMAININGS)
        .store_query_id(query_id)
        .storeRef(custom_response_payload!)
        .endCell();
}
