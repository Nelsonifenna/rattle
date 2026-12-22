import "../constants/errors"
import "../constants/op-codes"
import "../data/basic-types"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"

import "../logic/tx-utils"

@method_id(0x770)
fun revert_call(
    sender_address: slice,
    owner_address: slice,
    in_msg_body: slice,
) {
    send_message(
        sender_address,
        0,
        beginCell()
            .store_op_code(OP_REVERT_CALL)
            .store_query_id(99999999)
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
