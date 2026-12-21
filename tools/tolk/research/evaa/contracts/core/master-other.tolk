import "../constants/op-codes"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../data/basic-types"

import "../external/constants"

import "../logic/tx-utils"

fun get_store_process(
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
    var ds: dict = contract.getData();
    var in_msg_body_data: dict = in_msg_body.loadRef();
    in_msg_body.assertEnd();

    send_message(
        sender_address,
        0,
        beginCell()
            .store_op_code(OP_GET_STORE_RESPONSE)
            .store_query_id(query_id)
            .storeRef(in_msg_body_data!)
            .storeRef(ds!)
            .endCell(),
        `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
    );
    return;
}
