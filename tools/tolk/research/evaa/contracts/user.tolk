// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
tolk 1.5.0

import "constants/constants"
import "constants/errors"
import "constants/fees"

import "constants/op-codes"
import "core/user-admin"
import "core/user-liquidate"
import "core/user-other"
import "core/user-supply"
import "core/user-supply-withdrawal"
import "data/asset-config-packer"
import "data/asset-dynamics-packer"

import "data/basic-types"
import "data/prices-packed"
import "data/universal-dict"

import "external/constants"
import "external/ton"

import "logic/addr-calc"
import "logic/tx-utils"
import "logic/user-get-methods"
import "logic/user-revert-call"
import "logic/user-upgrade"

import "logic/user-utils"
import "logic/utils"
import "messages/idle-message"
import "messages/liquidate-message"

import "messages/supply-message"
import "messages/supply-withdraw-message"
import "messages/upgrade-header"

import "storage/user-storage"
import "storage/user-upgrade"


@method_id(0x777)
fun handle_transaction(
    sender_address: slice,
    in_msg_body_original: slice,
    my_balance: int,
    msg_value: int,
    in_msg_full: dict,
    in_msg_body: slice,
) {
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

    var op: int = in_msg_body.load_op_code();
    var query_id: int = in_msg_body.load_query_id();

    if (op == OP_SUPPLY_USER) {
        try {
            supply_user_process(
                sender_address,
                in_msg_body_original,
                my_balance,
                msg_value,
                in_msg_full,
                in_msg_body,
                code_version,
                master_address,
                owner_address,
                user_principals,
                state,
                user_rewards,
                backup_cell_1,
                backup_cell_2,
                op,
                query_id,
            );
        } catch (error_code) {
            emit_log_crash(error_code, op, query_id);
            supply_user_handle_exception(in_msg_body, master_address, owner_address, query_id);
        }
        return;
    }

    if (op == OP_SUPPLY_WITHDRAW_USER) {
        try {
            supply_withdraw_user_process(
                sender_address,
                in_msg_body_original,
                my_balance,
                msg_value,
                in_msg_full,
                in_msg_body,
                code_version,
                master_address,
                owner_address,
                user_principals,
                state,
                user_rewards,
                backup_cell_1,
                backup_cell_2,
                op,
                query_id,
            );
        } catch (error_code) {
            emit_log_crash(error_code, op, query_id);
            supply_withdraw_user_handle_exception(
                in_msg_body,
                master_address,
                owner_address,
                query_id,
            );
        }
        return;
    }

    if (op == OP_SUPPLY_WITHDRAW_FAIL) {
        supply_withdraw_fail_process(
            sender_address,
            in_msg_body_original,
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            code_version,
            master_address,
            owner_address,
            user_principals,
            state,
            user_rewards,
            backup_cell_1,
            backup_cell_2,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_SUPPLY_WITHDRAW_SUCCESS) {
        try {
            supply_withdraw_success_process(
                sender_address,
                in_msg_body_original,
                my_balance,
                msg_value,
                in_msg_full,
                in_msg_body,
                code_version,
                master_address,
                owner_address,
                user_principals,
                state,
                user_rewards,
                backup_cell_1,
                backup_cell_2,
                op,
                query_id,
            );
        } catch (error_code) {
            emit_log_crash(error_code, op, query_id);
            supply_withdraw_success_handle_exception(
                code_version,
                master_address,
                owner_address,
                user_principals,
                state,
                user_rewards,
                backup_cell_1,
                backup_cell_2,
                query_id,
            );
        }
        return;
    }

    if (op == OP_LIQUIDATE_USER) {
        try {
            liquidate_user_process(
                sender_address,
                in_msg_body_original,
                my_balance,
                msg_value,
                in_msg_full,
                in_msg_body,
                code_version,
                master_address,
                owner_address,
                user_principals,
                state,
                user_rewards,
                backup_cell_1,
                backup_cell_2,
                op,
                query_id,
            );
        } catch (error_code) {
            emit_log_crash(error_code, op, query_id);
            liquidate_user_handle_exception(in_msg_body, master_address, owner_address, query_id);
        }
        return;
    }
    if (op == OP_LIQUIDATE_SUCCESS) {
        try {
            liquidate_success_process(
                sender_address,
                in_msg_body_original,
                my_balance,
                msg_value,
                in_msg_full,
                in_msg_body,
                code_version,
                master_address,
                owner_address,
                user_principals,
                state,
                user_rewards,
                backup_cell_1,
                backup_cell_2,
                op,
                query_id,
            );
        } catch (error_code) {
            emit_log_crash(error_code, op, query_id);
            liquidate_success_handle_exception(
                code_version,
                master_address,
                owner_address,
                user_principals,
                state,
                user_rewards,
                backup_cell_1,
                backup_cell_2,
                query_id,
            );
        }
        return;
    }
    if (op == OP_LIQUIDATE_FAIL) {
        liquidate_fail_process(
            sender_address,
            in_msg_body_original,
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            code_version,
            master_address,
            owner_address,
            user_principals,
            state,
            user_rewards,
            backup_cell_1,
            backup_cell_2,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_IDLE_USER) {
        idle_user_process(
            sender_address,
            in_msg_body_original,
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            code_version,
            master_address,
            owner_address,
            user_principals,
            state,
            user_rewards,
            backup_cell_1,
            backup_cell_2,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_DO_DATA_CHECKS) {
        return;
    }

    revert_call(sender_address, owner_address, in_msg_body_original);
}

fun onInternalMessage(my_balance: int, msg_value: int, in_msg_full: cell, in_msg_body: slice) {
    var cs: slice = in_msg_full!.beginParse();
    var flags: int = cs.loadUint(4);

    if ((flags & 1) != 0) {
        return;
    }

    var sender_address: slice = cs.loadMsgAddress();
    var (wc, addr_hash) = sender_address.parseStdAddress();

    var (wc_master, _) = currentAddressSlice().parseStdAddress();
    assert (wc == wc_master) throw ERROR_DIFFERENT_WORKCHAIN;

    var in_msg_body_onchain_getter_copy: slice = in_msg_body;
    var op: int = in_msg_body_onchain_getter_copy.loadCoins();
    if (op == OP_GET_STORE) {
        var query_id: int = in_msg_body_onchain_getter_copy.load_query_id();
        var in_msg_body_data: dict = in_msg_body_onchain_getter_copy.loadRef();
        in_msg_body_onchain_getter_copy.assertEnd();

        get_store_process(
            query_id,
            in_msg_body_data,
            sender_address,
        );
        return;
    }

    var ds: slice = contract.getData()!.beginParse();
    var self_code_version: int = ds.loadCoins();
    var master_address: slice = ds.loadMsgAddress();

    assert (
        is_slice_data_equal(sender_address, master_address)
    ) throw ERROR_MESSAGE_NOT_FROM_MASTER;

    var in_msg_body_original: slice = in_msg_body;

    var (
        tail_after_header: slice,
        (expected_code_version: int, upgrade_info_cell: dict, upgrade_exec: int),
    ) = `user::upgrade::load_header`(in_msg_body);
    in_msg_body = tail_after_header;

    if (expected_code_version > self_code_version) {
        var (wc, addr_hash) = sender_address.parseStdAddress();
        var (in_msg_body_mutated: slice, stop_execute: int) = upgrade_user_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            self_code_version,
            master_address,
            upgrade_info_cell,
            expected_code_version,
            upgrade_exec,
            ds,
            in_msg_body_original,
        );
        in_msg_body = in_msg_body_mutated;
        if (stop_execute != 0) {
            return;
        }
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

@method_id(667)
fun `user::upgrade::store_header_compat_keeper`(
    source: builder,
    user_version: int,
    upgrade_info: dict,
    upgrade_exec: int,
): builder {
    return `user::upgrade::store_header_compat`(source, user_version, upgrade_info, upgrade_exec);
}
