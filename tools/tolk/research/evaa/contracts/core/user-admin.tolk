// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"

import "../logic/tx-utils"
import "../messages/idle-message"
import "../storage/user-storage"

fun idle_user_process(
    sender_address: slice,
    in_msg_body_original: slice,
    my_balance: int,
    msg_value: int,
    in_msg_full: dict,
    in_msg_body: slice,
    code_version: int,
    master_address: slice,
    owner_address: slice,
    user_principals: dict,
    state: int,
    user_rewards: dict,
    backup_cell_1: dict,
    backup_cell_2: dict,
    op: int,
    query_id: int,
) {
    var (originator_address: slice, subaccount_id: int) = parse_idle_user_message(in_msg_body);

    send_message(
        originator_address,
        0,
        pack_idle_excess_message(query_id),
        `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE` + 2,
    );
    return;
}
