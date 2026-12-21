import "../constants/op-codes"
import "../data/basic-types"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"

import "../external/ton"

fun parse_idle_master_message(cs: slice): (slice, int) {
    var target_address: slice = cs.loadMsgAddress();
    var subaccount_id: int = 0;
    if (cs.remainingBitsCount() == 16) {
        subaccount_id = cs.loadInt(16);
    }
    cs.assertEnd();

    return (target_address, subaccount_id);
}

fun pack_idle_user_message(
    query_id: int,
    originator_address: slice,
    subaccount_id: int,
): dict {
    return beginCell()
        .store_op_code(OP_IDLE_USER)
        .store_query_id(query_id)
        .storeSlice(originator_address)
        .storeInt(subaccount_id, 16)
        .endCell();
}

fun parse_idle_user_message(cs: slice): (slice, int) {
    return (cs.loadMsgAddress(), cs.loadInt(16));
}

fun pack_idle_excess_message(query_id: int): dict {
    return beginCell().store_op_code(OP_IDLE_EXCESS).store_query_id(query_id).endCell();
}
