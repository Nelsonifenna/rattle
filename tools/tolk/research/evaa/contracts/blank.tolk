import "@stdlib/tvm-lowlevel"

import "constants/errors"
import "constants/op-codes"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "external/constants"

@method_id(7)
fun get_current_workchain(): int {
    var (wc, _) = currentAddressSlice().parseStdAddress();
    return (wc);
}

@pure
fun __load_header_asm_impl(cs: slice): (slice, (
        int,
        dict,
        int,
    )) asm """
    LDGRAMS     // int user_version = cs~load_coins();
    LDOPTREF    // dict upgrade_info = cs~load_maybe_ref();
    2 LDI       // int upgrade_exec = cs~load_bool_ext();
    3 1 BLKSWAP // return (cs, (user_version, upgrade_info, upgrade_exec) );
"""

@method_id(17)
fun `user::upgrade::load_header`(cs: slice): (slice, (int, dict, int)) {
    return __load_header_asm_impl(cs);
}

// https://docs.ton.org/develop/smart-contracts/messages
@method_id(12)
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

@method_id(0x137)
fun on_upgrade(my_balance: int, msg_value: int, in_msg_full: dict, in_msg_body: slice): slice {
    return in_msg_body;
}

@pure
fun __begin_cell_with_op_code_and_query_id(): builder asm """
    NEWC // begin_cell()
    15 PUSHINT // |   ( op::revert_call = 0xF = 15 )
    SWAP       // |-> .store_op_code(op::revert_call)
    32 STU     // |   ( = .store_uint(op_code, 32) )
    99999999 PUSHINT // |
    SWAP             // |-> .store_query_id(99999999)
    64 STU           // |
"""

@method_id(0x770)
fun revert_call(
    sender_address: slice,
    owner_address: slice,
    in_msg_body: slice,
) {
    send_message(
        sender_address,
        0,

        __begin_cell_with_op_code_and_query_id()
            .storeSlice(owner_address)
            .storeRef(
                beginCell().storeSlice(in_msg_body).endCell(),
            )
            .endCell(),
        `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
    );
    commitContractDataAndActions();
    throw ERROR_USER_CODE_VERSION_MISMATCH;
}

@method_id(0x777)
fun handle_transaction(
    sender_address: slice,
    in_msg_body_original: slice,
    my_balance: int,
    msg_value: int,
    in_msg_full: dict,
    in_msg_body: slice,
) {
    var ds: slice = contract.getData()!.beginParse();
    ds.loadMsgAddress();
    var owner_address: slice = ds.loadMsgAddress();

    revert_call(sender_address, owner_address, in_msg_body_original);
}

fun onInternalMessage(my_balance: int, msg_value: int, in_msg_full: cell, in_msg_body: slice) {
    var cs: slice = in_msg_full!.beginParse();
    var flags: int = cs.loadUint(4);
    var sender_address: slice = cs.loadMsgAddress();

    assert ((flags & 1) == 0) throw ERROR_BOUNCED_ON_BLANK;

    var ds: slice = contract.getData()!.beginParse();
    var master_address: slice = ds.loadMsgAddress();
    assert (
        is_slice_data_equal(sender_address, master_address)
    ) throw ERROR_MESSAGE_NOT_FROM_MASTER;

    var in_msg_body_original: slice = in_msg_body;

    var (
        tail_after_header: slice,
        (_, upgrade_info_cell: dict, upgrade_exec: int),
    ) = `user::upgrade::load_header`(in_msg_body);
    in_msg_body = tail_after_header;

    if ((upgrade_info_cell == null)) {
        var owner_address: slice = ds.loadMsgAddress();
        revert_call(sender_address, owner_address, in_msg_body_original);
        return;
    }
    var upgrade_info: slice = upgrade_info_cell!.beginParse();
    assert (upgrade_info.remainingRefsCount() == 2) throw ERROR_BROKEN_UPGRADE_INFO;
    var new_code: dict = upgrade_info.loadRef();
    var new_data: dict = upgrade_info.preloadRef();

    contract.setCodePostponed(new_code);
    setTvmRegisterC3(transformSliceToContinuation(new_code!.beginParse()));
    contract.setData(new_data);

    if (upgrade_exec != 0) {
        in_msg_body = on_upgrade(my_balance, msg_value, in_msg_full, in_msg_body);
    }

    handle_transaction(
        sender_address,
        in_msg_body_original,
        my_balance,
        msg_value,
        in_msg_full,
        in_msg_body,
    );
    return;
}
