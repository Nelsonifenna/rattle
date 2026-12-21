import "@stdlib/tvm-dicts"
import "@stdlib/tvm-lowlevel"
import "user-revert-call"
import "../constants/constants"

import "../constants/errors"
import "../constants/op-codes"
import "../data/basic-types"
import "../external/constants"

import "../logic/tx-utils"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../messages/upgrade-header"

import "../storage/user-storage"
import "../storage/user-upgrade"

@method_id(0x137)
fun on_upgrade(my_balance: int, msg_value: int, in_msg_full: dict, in_msg_body: slice): slice {
    var ds: slice = contract.getData()!.beginParse();
    var code_version: int = ds.loadCoins();
    var master_address: slice = ds.loadMsgAddress();
    var owner_address: slice = ds.loadMsgAddress();
    var user_principals: dict = ds.loadDict();
    var state: int = ds.loadInt(64);

    if (ds.isEmpty()) {
        var user_rewards: dict = createEmptyDict();
        var backup_cell_1: dict = null;
        var backup_cell_2: dict = null;
        `user::storage::save`(
            code_version,
            master_address,
            owner_address,
            user_principals,
            state,
            user_rewards,
            backup_cell_1,
            backup_cell_2,
        );
    }

    return in_msg_body;
}

fun upgrade_user_process(
    my_balance: int,
    msg_value: int,
    in_msg_full: dict,
    in_msg_body: slice,
    sender_address: slice,
    addr_hash: int,
    self_code_version: int,
    expected_master_address: slice,
    upgrade_info_cell: dict,
    expected_code_version: int,
    upgrade_exec: int,
    ds: slice,
    in_msg_body_original: slice,
): (slice, int) {
    var (
        code_version: int,
        master_address: slice,
        owner_address: slice,
        user_principals: dict,
        state: int,
        user_rewards: dict,
        backup_cell_1: dict,
        backup_cell_2: dict,
    ) = `user::storage::load`();

    if (state == `user_state::free`) {
        try {
            assert (!((upgrade_info_cell == null))) throw ERROR_BROKEN_UPGRADE_INFO;

            var data_without_version: slice = contract.getData()!.beginParse();
            data_without_version.skip_coins();
            var old_data_hash: int = data_without_version!.hash();

            var upgrade_info: slice = upgrade_info_cell!.beginParse();
            assert (upgrade_info.remainingRefsCount() == 2) throw ERROR_BROKEN_UPGRADE_INFO;
            var new_code: dict = upgrade_info.loadRef();
            var new_data: dict = upgrade_info.preloadRef();

            contract.setCodePostponed(new_code);

            setTvmRegisterC3(transformSliceToContinuation(new_code!.beginParse()));

            var allow_data_change: int = 0;

            if (code_version == 0) {
                allow_data_change = (-1);
            }

            contract.setData(
                beginCell()
                    .storeCoins(expected_code_version)
                    .storeSlice(data_without_version)
                    .endCell(),
            );

            in_msg_body = on_upgrade(my_balance, msg_value, in_msg_full, in_msg_body);

            dispatchUpgrade(
                my_balance,
                msg_value,
                in_msg_full,
                beginCell()
                    .writeUpgrade(expected_code_version, null, (-1))
                    .store_op_code(OP_DO_DATA_CHECKS)
                    .store_query_id(0)
                    .endCell()!
                    .beginParse(),
            );

            if (allow_data_change == 0) {
                var new_data_without_version: slice = contract.getData()!.beginParse();
                var new_code_version_for_check: int = new_data_without_version.loadCoins();
                var new_data_hash: int = new_data_without_version!.hash();

                assert (
                    new_code_version_for_check == expected_code_version
                ) throw ERROR_USER_DATA_CHANGED;
                assert (old_data_hash == new_data_hash) throw ERROR_USER_DATA_CHANGED;
            }
        } catch {
            var owner_address: slice = ds.loadMsgAddress();
            revert_call(sender_address, owner_address, in_msg_body_original);
            return (in_msg_body, `ret::stop_execution`);
        }
    } else {
        return (in_msg_body, `ret::stop_execution`);
    }
    return (in_msg_body, `ret::continue_execution`);
}
