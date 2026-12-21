import "../constants/op-codes"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../data/basic-types"

import "../external/constants"

import "../logic/tx-utils"

fun get_store_process(
    query_id: int,
    in_msg_body: dict,
    sender_address: slice,
) {
    var ds: dict = contract.getData();

    send_message(
        sender_address,
        0,
        beginCell()
            .store_op_code(OP_GET_STORE_RESPONSE)
            .store_query_id(query_id)
            .storeRef(in_msg_body!)
            .storeRef(ds!)
            .endCell(),
        `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
    );

    return;
}
