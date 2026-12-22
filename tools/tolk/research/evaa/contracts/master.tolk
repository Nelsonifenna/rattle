// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
tolk 1.5.0

import "@stdlib/gas-payments"
import "@stdlib/tvm-dicts"
import "constants/constants"
import "constants/errors"
import "constants/fees"
import "constants/logs"

import "constants/op-codes"
import "core/master-add-to-reserve"
import "core/master-admin"
import "core/master-liquidate"
import "core/master-other"
import "core/master-revert-call"
import "core/master-supply"
import "core/master-supply-withdrawal"

import "data/asset-config-packer"
import "data/asset-dynamics-packer"
import "data/basic-types"
import "data/oracles-info"

import "data/prices-packed"
import "data/universal-dict"
import "external/constants"
import "external/ton"

import "logic/addr-calc"
import "logic/master-get-methods"
import "logic/master-if-active-check"

import "logic/master-utils"
import "logic/tx-utils"
import "logic/utils"
import "messages/admin-message"
import "messages/idle-message"
import "messages/liquidate-message"

import "messages/supply-message"
import "messages/supply-withdraw-message"
import "messages/upgrade-header"
import "storage/master-storage"
import "storage/master-upgrade"

import "storage/user-storage"
import "plugins/pyth/errors"
import "plugins/pyth/op_codes"
import "plugins/pyth/parse_price_feeds"
import "plugins/pyth/pyth_request"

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

    cs.loadMsgAddress();
    cs.loadCoins();
    cs.loadDict();
    cs.loadCoins();
    var fwd_fee: int = cs.loadCoins();

    var (
        meta: dict,
        upgrade_config: dict,
        asset_config_collection: dict,
        if_active: int,
        oracles_info: dict,
        admin: slice,
        tokens_keys: dict,
        asset_dynamics_collection: dict,
        supervisor: slice,
    ) = `master::storage::load`();

    if (~if_active != 0) {
        var stop_execute: int = if_active_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
        );
        if (stop_execute != 0) {
            return;
        }
    }

    var op: int = in_msg_body.load_op_code();

    if (op == OP_PYTH_RESPONSE_ERROR) {
        var (
            pyth_address: slice,
            _,
            _,
            _,
            _,
            _,
        ) = parse_oracles_info(oracles_info!.beginParse());
        assert (
            is_equal_msg_addr(sender_address, pyth_address) != 0
        ) throw ERROR_PYTH_NOT_AUTHORIZED;

        var (
            error_code: int,
            operation_code: int,
            operation_payload: dict,
        ) = parse_pyth_response_error(in_msg_body);

        var (op_code: int, query_id: int, operation_body: slice) = parse_operation_payload(
            operation_payload,
        );

        if (!(operation_code == OP_PYTH_PARSE_PRICE_FEED_UPDATES)) {
            emit_log_crash(error_code, operation_code, query_id);
            return;
        }

        if (op_code == OP_LIQUIDATE_MASTER_JETTON_PROCESS) {
            liquidate_handle_pyth_error_response(
                query_id,
                msg_value,
                fwd_fee,
                error_code,
                operation_body,
            );
            return;
        }

        if (op_code == OP_SUPPLY_WITHDRAW_MASTER_JETTON) {
            supply_withdraw_handle_pyth_error_response(
                query_id,
                msg_value,
                fwd_fee,
                error_code,
                operation_body,
            );
            return;
        }

        return;
    }

    if (op == OP_PYTH_PARSE_PRICE_FEED_UPDATES) {
        var (
            pyth_address,
            feeds_data,
            prices_ttl,
            _,
            _,
            _,
        ) = parse_oracles_info(oracles_info!.beginParse());

        assert (
            is_equal_msg_addr(sender_address, pyth_address) != 0
        ) throw ERROR_PYTH_NOT_AUTHORIZED;

        var (
            _,
            packed_prices: dict,
            pyth_sender: slice,
            operation_payload: dict,
        ) = parse_price_feed_updates_response(in_msg_body);

        var (op_code: int, query_id: int, operation_body: slice) = parse_operation_payload(
            operation_payload,
        );

        if (op_code == OP_LIQUIDATE_MASTER_JETTON_PROCESS) {
            assert (
                is_equal_msg_addr(pyth_sender, currentAddressSlice()) != 0
            ) throw ERROR_ONCHAIN_GETTER_INVALID_SENDER;

            var (
                evaa_operation_slice,
                master_jw_address,
                addr_hash,
                jetton_amount,
                initial_sender,
            ) = unpack_liquidate_master_jetton(operation_body);

            liquidate_master_jetton_pyth_process(
                my_balance,
                msg_value,
                evaa_operation_slice,
                master_jw_address,
                addr_hash,
                fwd_fee,
                meta,
                upgrade_config,
                asset_config_collection,
                if_active,
                oracles_info,
                admin,
                tokens_keys,
                asset_dynamics_collection,
                supervisor,
                query_id,
                jetton_amount,
                initial_sender,
                packed_prices,
                feeds_data,
                prices_ttl,
            );
            return;
        }

        if (op_code == OP_SUPPLY_WITHDRAW_MASTER_JETTON) {
            assert (
                is_equal_msg_addr(pyth_sender, currentAddressSlice()) != 0
            ) throw ERROR_ONCHAIN_GETTER_INVALID_SENDER;

            var (
                evaa_operation_slice,
                master_jw_address,
                addr_hash,
                jetton_amount,
                initial_sender,
            ) = unpack_supply_withdraw_master_jetton(operation_body);

            supply_withdraw_master_jetton_pyth_process(
                my_balance,
                msg_value,
                evaa_operation_slice,
                master_jw_address,
                addr_hash,
                fwd_fee,
                meta,
                upgrade_config,
                asset_config_collection,
                if_active,
                oracles_info,
                admin,
                tokens_keys,
                asset_dynamics_collection,
                supervisor,
                query_id,
                jetton_amount,
                initial_sender,
                packed_prices,
                feeds_data,
                prices_ttl,
            );

            return;
        }

        var initial_sender: slice = pyth_sender;

        if (op_code == OP_LIQUIDATE_MASTER) {
            try {
                liquidate_master_ton_pyth_process(
                    my_balance,
                    msg_value,
                    operation_body,
                    initial_sender,
                    fwd_fee,
                    meta,
                    upgrade_config,
                    asset_config_collection,
                    if_active,
                    oracles_info,
                    admin,
                    tokens_keys,
                    asset_dynamics_collection,
                    supervisor,
                    query_id,
                    packed_prices,
                    feeds_data,
                    prices_ttl,
                );
            } catch (error_code) {
                emit_log_crash(error_code, op_code, query_id);
                liquidate_master_ton_pyth_handle_exception(
                    initial_sender,
                    query_id,
                    error_code,
                    in_msg_full,
                );
            }
            return;
        }

        if (op_code == OP_SUPPLY_WITHDRAW_MASTER) {
            try {
                supply_withdraw_master_ton_pyth_process(
                    my_balance,
                    msg_value,
                    operation_body,
                    initial_sender,
                    fwd_fee,
                    meta,
                    upgrade_config,
                    asset_config_collection,
                    if_active,
                    oracles_info,
                    admin,
                    tokens_keys,
                    asset_dynamics_collection,
                    supervisor,
                    op,
                    query_id,
                    packed_prices,
                    feeds_data,
                    prices_ttl,
                );
            } catch (error_code) {
                emit_log_crash(error_code, op_code, query_id);
                supply_withdraw_master_ton_pyth_handle_exception(
                    initial_sender,
                    query_id,
                    error_code,
                    in_msg_full,
                );
            }
            return;
        }
    }

    var query_id: int = in_msg_body.load_query_id();

    if (op == OP_GET_STORE) {
        get_store_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_INIT_MASTER) {
        init_master_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_UPDATE_CONFIG) {
        update_config_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_ADD_NEW_TOKEN) {
        add_new_token_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_CLAIM_ASSET_RESERVES) {
        claim_asset_reserves_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_FORCE_ENABLE) {
        force_enable_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_FORCE_DISABLE_CONTRACT) {
        force_disable_contract_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_DISABLE_CONTRACT_FOR_UPGRADE) {
        disable_contract_for_upgrade_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_INIT_UPGRADE) {
        init_upgrade_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_SUBMIT_UPGRADE) {
        submit_upgrade_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_CANCEL_UPGRADE) {
        cancel_upgrade_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_IDLE_MASTER) {
        idle_master_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_SET_NEW_SUPERVISOR) {
        set_new_supervisor_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_SUPPLY_MASTER) {
        supply_master_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_SUPPLY_SUCCESS) {
        supply_success_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_SUPPLY_FAIL) {
        supply_fail_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_SUPPLY_WITHDRAW_MASTER_WITHOUT_PRICES) {
        try {
            supply_withdraw_master_ton_pyth_process(
                my_balance,
                msg_value,
                in_msg_body,
                sender_address,
                fwd_fee,
                meta,
                upgrade_config,
                asset_config_collection,
                if_active,
                oracles_info,
                admin,
                tokens_keys,
                asset_dynamics_collection,
                supervisor,
                op,
                query_id,
                null,
                null,
                0,
            );
        } catch (error_code) {
            emit_log_crash(error_code, op, query_id);
            supply_withdraw_handle_exception(
                my_balance,
                msg_value,
                in_msg_body,
                sender_address,
                fwd_fee,
                upgrade_config,
                asset_config_collection,
                query_id,
                error_code,
            );
        }
        return;
    }

    if (op == OP_SUPPLY_WITHDRAW_UNSATISFIED) {
        try {
            supply_withdraw_unsatisfied_process(
                my_balance,
                msg_value,
                in_msg_full,
                in_msg_body,
                sender_address,
                addr_hash,
                fwd_fee,
                meta,
                upgrade_config,
                asset_config_collection,
                if_active,
                oracles_info,
                admin,
                tokens_keys,
                asset_dynamics_collection,
                supervisor,
                op,
                query_id,
            );
        } catch (error_code) {
            if (error_code == ERROR_SUPPLY_WITHDRAW_UNSATISFIED_FAKE_SENDER) {
                throw error_code;
            }
            emit_log_crash(error_code, op, query_id);
            supply_withdraw_unsatisfied_handle_exception(
                my_balance,
                msg_value,
                in_msg_body,
                sender_address,
                fwd_fee,
                upgrade_config,
                asset_config_collection,
                query_id,
            );
        }
        return;
    }

    if (op == OP_SUPPLY_WITHDRAW_SATISFIED) {
        try {
            supply_withdraw_satisfied_process(
                my_balance,
                msg_value,
                in_msg_full,
                in_msg_body,
                sender_address,
                addr_hash,
                fwd_fee,
                meta,
                upgrade_config,
                asset_config_collection,
                if_active,
                oracles_info,
                admin,
                tokens_keys,
                asset_dynamics_collection,
                supervisor,
                op,
                query_id,
            );
        } catch (error_code) {
            if (error_code == ERROR_SUPPLY_WITHDRAW_SATISFIED_FAKE_SENDER) {
                throw error_code;
            }
            emit_log_crash(error_code, op, query_id);
            supply_withdraw_satisfied_handle_exception(
                my_balance,
                msg_value,
                in_msg_body,
                sender_address,
                fwd_fee,
                upgrade_config,
                asset_config_collection,
                query_id,
            );
        }
        return;
    }

    if (op == OP_LIQUIDATE_UNSATISFIED) {
        liquidate_unsatisfied_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_LIQUIDATE_SATISFIED) {
        try {
            liquidate_satisfied_process(
                my_balance,
                msg_value,
                in_msg_full,
                in_msg_body,
                sender_address,
                addr_hash,
                fwd_fee,
                meta,
                upgrade_config,
                asset_config_collection,
                if_active,
                oracles_info,
                admin,
                tokens_keys,
                asset_dynamics_collection,
                supervisor,
                op,
                query_id,
            );
        } catch (error_code) {
            if (error_code == ERROR_LIQUIDATE_SATISFIED_FAKE_SENDER) {
                throw error_code;
            }
            emit_log_crash(error_code, op, query_id);
            liquidate_satisfied_handle_exception(
                my_balance,
                msg_value,
                in_msg_body,
                sender_address,
                fwd_fee,
                upgrade_config,
                asset_config_collection,
                query_id,
            );
        }
        return;
    }

    if (op == OP_REVERT_CALL) {
        revert_call_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    if (op == OP_ADD_TO_RESERVE) {
        add_to_reserve_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    if (op == `jetton_op::transfer_notification`) {
        // https://github.com/ton-blockchain/TEPs/blob/master/text/0074-jettons-standard.md

        var jetton_amount: int = in_msg_body.loadCoins();
        var initial_sender: slice = in_msg_body.loadMsgAddress();

        var (_, f: int) = tokens_keys.evaaGet(256, addr_hash);
        assert (f != 0) throw ERROR_RECEIVED_UNSUPPORTED_JETTON;

        var load_ref: int = in_msg_body.loadInt(1);
        if (load_ref != 0) {
            in_msg_body = in_msg_body.preloadRef()!.beginParse();
        }

        var jetton_op_code: int = in_msg_body.load_op_code();

        var (
            _,
            user_version: int,
            _,
            _,
            _,
            user_code: dict,
            _,
            _,
        ) = unpack_upgrade_config(upgrade_config);

        try {
            if (jetton_op_code == OP_SUPPLY_MASTER) {
                supply_master_jetton_process(
                    my_balance,
                    msg_value,
                    in_msg_full,
                    in_msg_body,
                    sender_address,
                    addr_hash,
                    fwd_fee,
                    meta,
                    upgrade_config,
                    asset_config_collection,
                    if_active,
                    oracles_info,
                    admin,
                    tokens_keys,
                    asset_dynamics_collection,
                    supervisor,
                    jetton_op_code,
                    query_id,
                    jetton_amount,
                    initial_sender,
                    user_version,
                    user_code,
                );
                return;
            } else if (jetton_op_code == OP_SUPPLY_WITHDRAW_MASTER_WITHOUT_PRICES) {
                supply_withdraw_master_jetton_without_prices_process(
                    my_balance,
                    msg_value,
                    in_msg_full,
                    in_msg_body,
                    sender_address,
                    addr_hash,
                    fwd_fee,
                    meta,
                    upgrade_config,
                    asset_config_collection,
                    if_active,
                    oracles_info,
                    admin,
                    tokens_keys,
                    asset_dynamics_collection,
                    supervisor,
                    jetton_op_code,
                    query_id,
                    jetton_amount,
                    initial_sender,
                    user_version,
                    user_code,
                );
                return;
            } else if (jetton_op_code == OP_SUPPLY_WITHDRAW_MASTER_JETTON) {
                supply_withdraw_master_jetton_request_process(
                    my_balance,
                    msg_value,
                    in_msg_full,
                    in_msg_body,
                    sender_address,
                    addr_hash,
                    fwd_fee,
                    meta,
                    upgrade_config,
                    asset_config_collection,
                    if_active,
                    oracles_info,
                    admin,
                    tokens_keys,
                    asset_dynamics_collection,
                    supervisor,
                    jetton_op_code,
                    query_id,
                    jetton_amount,
                    initial_sender,
                    user_version,
                    user_code,
                );
                return;
            } else if (jetton_op_code == OP_LIQUIDATE_MASTER) {
                liquidate_master_jetton_request(
                    my_balance,
                    msg_value,
                    in_msg_full,
                    in_msg_body,
                    sender_address,
                    addr_hash,
                    fwd_fee,
                    meta,
                    upgrade_config,
                    asset_config_collection,
                    if_active,
                    oracles_info,
                    admin,
                    tokens_keys,
                    asset_dynamics_collection,
                    supervisor,
                    jetton_op_code,
                    query_id,
                    jetton_amount,
                    initial_sender,
                    user_version,
                    user_code,
                );
                return;
            } else if (jetton_op_code == OP_ADD_TO_RESERVE) {
                add_to_reserve_jetton_process(
                    my_balance,
                    msg_value,
                    in_msg_full,
                    in_msg_body,
                    sender_address,
                    addr_hash,
                    fwd_fee,
                    meta,
                    upgrade_config,
                    asset_config_collection,
                    if_active,
                    oracles_info,
                    admin,
                    tokens_keys,
                    asset_dynamics_collection,
                    supervisor,
                    jetton_op_code,
                    query_id,
                    jetton_amount,
                    initial_sender,
                    user_version,
                    user_code,
                );
                return;
            } else {
                msg_value -= (calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
                    `fee::unfinished_runtime_gas` +
                    storage_fees());
                var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;
                respond_send_jetton(
                    sender_address,
                    initial_sender,
                    query_id,
                    jetton_amount,
                    beginCell()
                        .store_op_code(ERROR_UNSUPPORTED_JETTON_OP_CODE)
                        .storeRef(in_msg_full!)
                        .endCell(),
                    forward_ton_amount,
                );
                return;
            }
        } catch (error_code) {
            emit_log_crash(error_code, jetton_op_code, query_id);
            msg_value -= (calculateGasFee(`constants::wc_master`, getGasConsumedAtTheMoment()) +
                `fee::unfinished_runtime_gas` +
                storage_fees());
            var forward_ton_amount: int = msg_value - `fee::jetton_transfer`;
            respond_send_jetton(
                sender_address,
                initial_sender,
                query_id,
                jetton_amount,
                beginCell()
                    .store_op_code(ERROR_JETTON_EXECUTION_CRASHED)
                    .storeRef(in_msg_full!)
                    .endCell(),
                forward_ton_amount,
            );
            return;
        }
    }

    if (op == `jetton_op::excesses`) {
        return;
    }

    if (op == OP_DO_DATA_CHECKS) {
        do_data_checks_process(
            my_balance,
            msg_value,
            in_msg_full,
            in_msg_body,
            sender_address,
            addr_hash,
            fwd_fee,
            meta,
            upgrade_config,
            asset_config_collection,
            if_active,
            oracles_info,
            admin,
            tokens_keys,
            asset_dynamics_collection,
            supervisor,
            op,
            query_id,
        );
        return;
    }

    throw 0xffff;
}
