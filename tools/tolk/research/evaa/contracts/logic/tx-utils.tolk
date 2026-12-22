import "addr-calc"
import "../constants/constants"
import "../constants/logs"
import "../data/basic-types"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"

import "../external/ton"

import "../messages/upgrade-header"

const `jetton_op::transfer` = 0x0f8a7ea5
const `jetton_op::transfer_notification` = 0x7362d09c
const `jetton_op::excesses` = 0xd53276db

// https://docs.ton.org/develop/smart-contracts/messages
fun send_message(
    to_address: slice,
    nano_ton_amount: int,
    content: dict,
    mode: int,
) {
    var msg = beginCell()
        .storeUint(0x10, 6)
        .storeSlice(to_address)
        .storeCoins(nano_ton_amount)
        .storeUint(0, 1 + 4 + 4 + 64 + 32 + 1)
        .storeMaybeRef(content);

    sendRawMessage(msg.endCell(), mode);
}

fun send_jetton(
    my_jetton_wallet_address: slice,
    to_address: slice,
    query_id: int,
    amount: int,
    nano_ton_attachment: int,
    body: dict,
    mode: int,
) {
    send_message(
        my_jetton_wallet_address,
        0,
        beginCell()
            .store_op_code(`jetton_op::transfer`)
            .store_query_id(query_id)
            .storeCoins(amount)
            .storeSlice(to_address)
            .storeSlice(to_address)
            .storeMaybeRef(body)
            .storeCoins(nano_ton_attachment)
            .storeMaybeRef(body)
            .endCell(),
        mode,
    );
}

fun send_jetton_with_specified_fee(
    my_jetton_wallet_address: slice,
    to_address: slice,
    query_id: int,
    amount: int,
    ton_amount: int,
    nano_ton_attachment: int,
    body: dict,
    mode: int,
) {
    send_message(
        my_jetton_wallet_address,
        ton_amount,
        beginCell()
            .store_op_code(`jetton_op::transfer`)
            .store_query_id(query_id)
            .storeCoins(amount)
            .storeSlice(to_address)
            .storeSlice(to_address)
            .storeMaybeRef(body)
            .storeCoins(nano_ton_attachment)
            .storeMaybeRef(body)
            .endCell(),
        mode,
    );
}

fun respond_send_jetton(
    my_jetton_wallet_address: slice,
    to_address: slice,
    query_id: int,
    amount: int,
    body: dict,
    forward_ton_amount: int,
) {
    send_jetton(
        my_jetton_wallet_address,
        to_address,
        query_id,
        amount,
        forward_ton_amount,
        body,
        `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
    );
}

fun reserve_and_send_rest(
    nano_ton_amount_to_reserve: int,
    to_address: slice,
    content: dict,
) {
    reserveToncoinsOnBalance(nano_ton_amount_to_reserve, `reserve::REGULAR`);
    send_message(to_address, 0, content, `sendmode::CARRY_ALL_BALANCE`);
}

fun try_reserve_and_send_rest(
    nano_ton_amount_to_reserve: int,
    to_address: slice,
    content: dict,
) {
    reserveToncoinsOnBalance(nano_ton_amount_to_reserve, `reserve::AT_MOST`);
    send_message(to_address, 0, content, `sendmode::CARRY_ALL_BALANCE` + 2);
}

fun send_message_to_evaa_user_sc_by_address(
    state_init: dict,
    ton_amount: int,
    user_version: int,
    upgrade_info: dict,
    evaa_user_sc_address: slice,
    content: builder,
    message_send_mode: int,
) {
    var msg: builder = beginCell()
        .storeUint(0x10, 6)
        .storeSlice(evaa_user_sc_address)
        .storeCoins(ton_amount)
        .storeUint(0, 1 + 4 + 4 + 64 + 32);

    if ((state_init == null)) {
        msg = msg.storeUint(1, 2);
    } else {
        msg = msg.storeUint(7, 3).storeRef(state_init!);
    }

    msg = msg.storeRef(
        beginCell().writeUpgrade(user_version, upgrade_info, (-1)).storeBuilder(content).endCell(),
    );

    sendRawMessage(msg.endCell(), message_send_mode);
}

fun send_message_to_evaa_user_sc(
    blank_code: dict,
    user_version: int,
    user_code: dict,
    owner_address: slice,
    content: dict,
    message_send_mode: int,
    subaccount_id: int,
) {
    var state_init: dict = calculate_user_state_init(blank_code, owner_address, subaccount_id);
    var evaa_user_sc_address: slice = calculate_address(state_init);

    var upgrade_info: dict = null;
    if (!(user_code == null)) {
        var user_data: dict = calculate_user_init_data(user_version, owner_address);
        upgrade_info = beginCell().storeRef(user_code!).storeRef(user_data!).endCell();
    }

    send_message_to_evaa_user_sc_by_address(
        state_init,
        0,
        user_version,
        upgrade_info,
        evaa_user_sc_address,
        beginCell().storeSlice(content!.beginParse()),
        message_send_mode,
    );
}

fun send_asset_ext(
    to_address: slice,
    query_id: int,
    addr_hash: int,
    amount: int,
    nano_ton_attachment: int,
    body: dict,
    mode: int,
) {
    if (addr_hash == `constants::ton_asset_id`) {
        send_message(
            to_address,
            amount,
            body,
            mode,
        );
    } else {
        send_jetton(
            calc_address_from_hash(addr_hash),
            to_address,
            query_id,
            amount,
            nano_ton_attachment,
            body,
            mode,
        );
    }
}

fun send_asset_ext_with_specified_fee(
    to_address: slice,
    query_id: int,
    addr_hash: int,
    amount: int,
    ton_amount: int,
    nano_ton_attachment: int,
    body: dict,
    mode: int,
) {
    if (addr_hash == `constants::ton_asset_id`) {
        send_message(
            to_address,
            amount + ton_amount,
            body,
            mode,
        );
    } else {
        send_jetton_with_specified_fee(
            calc_address_from_hash(addr_hash),
            to_address,
            query_id,
            amount,
            ton_amount,
            nano_ton_attachment,
            body,
            mode,
        );
    }
}

fun immediate_asset_refund(
    to_address: slice,
    query_id: int,
    asset_id: int,
    amount: int,
    body: dict,
    forward_ton_amount: int,
) {
    if (asset_id == `constants::ton_asset_id`) {
        send_message(
            to_address,
            0,
            body,
            `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
        );
    } else {
        respond_send_jetton(
            calc_address_from_hash(asset_id),
            to_address,
            query_id,
            amount,
            body,
            forward_ton_amount,
        );
    }
}

fun emit_log_simple(data: dict) {
    var msg = beginCell()
        .storeUint(12, 4)
        .storeUint(1, 2)
        .storeUint(256, 9)
        .storeUint(0, 256)
        .storeUint(1, 64 + 32 + 2)
        .storeRef(data!)
        .endCell();
    sendRawMessage(msg, 0);
}

fun emit_log_crash(error_code: int, op: int, query_id: int) {
    emit_log_simple(
        beginCell()
            .storeUint(`log::execution_crashed`, 8)
            .storeUint(error_code, 16)
            .store_op_code(op)
            .store_query_id(query_id)
            .endCell(),
    );
}
