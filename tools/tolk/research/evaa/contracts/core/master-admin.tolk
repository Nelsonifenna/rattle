import "@stdlib/tvm-dicts"
import "@stdlib/tvm-lowlevel"
import "../constants/constants"

import "../constants/errors"
import "../constants/logs"
import "../constants/op-codes"
import "../data/asset-config-packer"
import "../data/asset-dynamics-packer"
import "../data/basic-types"
import "../data/oracles-info"
import "../external/constants"

import "../logic/master-get-methods"
import "../logic/master-utils"
import "../logic/tx-utils"
import "../logic/utils"
import "../messages/admin-message"
import "../messages/idle-message"
import "../storage/master-storage"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../storage/master-upgrade"


fun init_master_process(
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
    assert (is_slice_data_equal(sender_address, admin)) throw ERROR_MESSAGE_NOT_FROM_ADMIN;

    var ds: slice = contract.getData()!.beginParse();
    ds.loadRef();
    ds.loadRef();
    ds.loadRef();
    var is_dynamics_exist: int = ds.loadUint(1);
    assert (is_dynamics_exist == 0) throw ERROR_ALREADY_INITED;

    var new_asset_config_collection: dict = in_msg_body.loadRef();
    var packed_data: dict = in_msg_body.loadRef();
    in_msg_body.assertEnd();
    var unpacked_data: slice = packed_data!.beginParse();
    var new_asset_dynamics_collection: dict = unpacked_data.loadRef();
    var new_tokens_keys: dict = unpacked_data.loadRef();
    oracles_info = unpacked_data.loadRef();

    unpacked_data.assertEnd();
    `master::storage::save`(
        meta,
        upgrade_config,
        new_asset_config_collection,
        if_active,
        oracles_info,
        admin,
        new_tokens_keys,
        new_asset_dynamics_collection,
        supervisor,
    );
    return;
}

fun update_config_process(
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
    assert (is_slice_data_equal(sender_address, admin)) throw ERROR_MESSAGE_NOT_FROM_ADMIN;
    var new_meta: dict = in_msg_body.loadRef();
    var new_config: dict = in_msg_body.loadRef();
    in_msg_body.assertEnd();

    var old_store: dict = contract.getData();

    var new_assets_dynamics_collection: dict = update_master_lm_indexes(
        asset_config_collection,
        asset_dynamics_collection,
    );

    var new_store: dict = beginCell()
        .storeRef(new_meta!)
        .storeRef(upgrade_config!)
        .storeRef(new_config!)
        .storeDict(new_assets_dynamics_collection)
        .endCell();

    var log_data: dict = beginCell()
        .storeUint(`log::update_config`, 8)
        .storeUint(blockchain.now(), 32)
        .storeRef(old_store!)
        .storeRef(new_store!)
        .endCell();

    emit_log_simple(log_data);

    contract.setData(new_store);

    dispatchUpgrade(
        my_balance,
        msg_value,
        in_msg_full,
        beginCell()
            .store_op_code(OP_DO_DATA_CHECKS)
            .store_query_id(query_id)
            .endCell()!
            .beginParse(),
    );

    return;
}

fun claim_asset_reserves_process(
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
    assert (is_slice_data_equal(sender_address, admin)) throw ERROR_CLAIM_ASSET_RESERVES_NOT_ADMIN;

    var enough_fee: int = claim_asset_reserves_min_attachment(fwd_fee);
    assert (msg_value >= enough_fee) throw ERROR_CLAIM_ASSET_RESERVES_TRANSACTION_FEES;

    var (
        target_address: slice,
        asset_id: int,
        amount_to_claim: int,
    ) = parse_claim_asset_reserves_message(in_msg_body);
    {
        var (
            _,
            _,
            total_supply_principal: int,
            total_borrow_principal: int,
            last_accrual: int,
            token_balance: int,
            tracking_supply_index: int,
            tracking_borrow_index: int,
            awaited_supply: int,
        ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, asset_id);

        var (s_rate: int, b_rate: int) = get_current_rates(
            asset_config_collection,
            asset_dynamics_collection,
            asset_id,
            blockchain.now() - last_accrual,
        );

        var (
            jw_address_hash: int,
            decimals: int,
            _,
            _,
            _,
            _,
            _,
            _,
            _,
            _,
            _,
            _,
            _,
            _,
            _,
            _,
            min_principal_for_rewards: int,
            base_tracking_supply_speed: int,
            base_tracking_borrow_speed: int,
            _,
            _,
            _,
            _,
        ) = `asset_config_collection:get_unpacked`(asset_config_collection, asset_id);

        (tracking_supply_index, tracking_borrow_index) = accrue_tracking_indexes(
            tracking_supply_index,
            tracking_borrow_index,
            last_accrual,
            total_supply_principal,
            total_borrow_principal,
            decimals,
            min_principal_for_rewards,

            base_tracking_supply_speed,
            base_tracking_borrow_speed,
        );

        assert (!(amount_to_claim > token_balance)) throw ERROR_CLAIM_ASSET_RESERVES_NOT_ENOUGH;

        var asset_reserves: int = get_asset_reserves_direct(
            token_balance,
            s_rate,
            total_supply_principal,
            b_rate,
            total_borrow_principal,
        );
        assert (!(amount_to_claim > asset_reserves)) throw ERROR_CLAIM_ASSET_RESERVES_TOO_MUCH;

        var log_data: dict = beginCell()
            .storeUint(`log::claim_asset_reserves`, 8)
            .storeUint(blockchain.now(), 32)
            .storeSlice(target_address)
            .store_asset_id(asset_id)
            .store_amount(amount_to_claim)
            .store_balance(token_balance - amount_to_claim)
            .endCell();

        emit_log_simple(log_data);

        send_asset_ext(
            target_address,
            query_id,
            jw_address_hash,
            amount_to_claim,
            0,
            beginCell().endCell(),
            `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
        );

        asset_dynamics_collection.`asset_dynamics_collection:set_packed`(
            asset_id,
            s_rate,
            b_rate,
            total_supply_principal,
            total_borrow_principal,
            blockchain.now(),
            token_balance - amount_to_claim,
            tracking_supply_index,
            tracking_borrow_index,
            awaited_supply,
        );
    }

    `master::storage::save`(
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

    return;
}

fun force_enable_process(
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
    assert (
        is_slice_data_equal(sender_address, admin) | is_slice_data_equal(sender_address, supervisor)
    ) throw ERROR_MESSAGE_NOT_FROM_ADMIN;

    var log_data: dict = beginCell()
        .storeUint(`log::enable`, 8)
        .storeUint(blockchain.now(), 32)
        .endCell();
    emit_log_simple(log_data);

    `master::storage::save`(
        meta,
        upgrade_config,
        asset_config_collection,
        -1,
        oracles_info,
        admin,
        tokens_keys,
        asset_dynamics_collection,
        supervisor,
    );
    return;
}

fun force_disable_contract_process(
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
    assert (
        is_slice_data_equal(sender_address, admin) | is_slice_data_equal(sender_address, supervisor)
    ) throw ERROR_MESSAGE_NOT_FROM_ADMIN;

    var log_data: dict = beginCell()
        .storeUint(`log::disable`, 8)
        .storeUint(blockchain.now(), 32)
        .endCell();
    emit_log_simple(log_data);

    `master::storage::save`(
        meta,
        upgrade_config,
        asset_config_collection,
        0,
        oracles_info,
        admin,
        tokens_keys,
        asset_dynamics_collection,
        supervisor,
    );
    return;
}

fun disable_contract_for_upgrade_process(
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
    assert (is_slice_data_equal(sender_address, admin)) throw ERROR_MESSAGE_NOT_FROM_ADMIN;
    var (
        master_version: int,
        user_version: int,
        timeout: int,
        update_time: int,
        freeze_time: int,
        user_code: dict,
        new_master_code: dict,
        new_user_code: dict,
    ) = unpack_upgrade_config(upgrade_config);

    var new_upgrade_config: dict = pack_upgrade_config(
        master_version,
        user_version,
        timeout,
        update_time,
        blockchain.now(),
        user_code,
        new_master_code,
        new_user_code,
    );

    var log_data: dict = beginCell()
        .storeUint(`log::disable_for_upgrade`, 8)
        .storeUint(blockchain.now(), 32)
        .storeRef(upgrade_config!)
        .storeRef(new_upgrade_config!)
        .endCell();
    emit_log_simple(log_data);

    `master::storage::save`(
        meta,
        new_upgrade_config,
        asset_config_collection,
        0,
        oracles_info,
        admin,
        tokens_keys,
        asset_dynamics_collection,
        supervisor,
    );
    return;
}

fun init_upgrade_process(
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
    assert (is_slice_data_equal(sender_address, admin)) throw ERROR_MESSAGE_NOT_FROM_ADMIN;
    var (
        master_version: int,
        user_version: int,
        timeout: int,
        update_time: int,
        freeze_time: int,
        user_code: dict,
        new_master_code: dict,
        new_user_code: dict,
    ) = unpack_upgrade_config(upgrade_config);
    new_master_code = in_msg_body.loadMaybeRef();
    new_user_code = in_msg_body.loadMaybeRef();
    in_msg_body.assertEnd();
    var ts: int = blockchain.now();
    var new_upgrade_config: dict = pack_upgrade_config(
        master_version,
        user_version,
        timeout,
        ts + timeout,
        0,
        user_code,
        new_master_code,
        new_user_code,
    );

    var log_data: dict = beginCell()
        .storeUint(`log::init_upgrade`, 8)
        .storeUint(blockchain.now(), 32)
        .storeRef(upgrade_config!)
        .storeRef(new_upgrade_config!)
        .endCell();
    emit_log_simple(log_data);

    `master::storage::save`(
        meta,
        new_upgrade_config,
        asset_config_collection,
        if_active,
        oracles_info,
        admin,
        tokens_keys,
        asset_dynamics_collection,
        supervisor,
    );
    return;
}

@method_id(0x138)
fun on_upgrade_after_v7(
    my_balance: int,
    msg_value: int,
    in_msg_full: dict,
    in_msg_body: slice,
    new_upgrade_config: dict,
): slice {
    var ds: slice = contract.getData()!.beginParse();
    var meta: dict = ds.loadRef();
    var upgrade_config: dict = ds.loadRef();
    var marketConfig: dict = ds.loadRef();
    var unpacked_marked_config: slice = marketConfig!.beginParse();
    var asset_config_collection: dict = unpacked_marked_config.loadDict();
    var if_active: int = unpacked_marked_config.loadInt(8);
    var admin: slice = unpacked_marked_config.loadMsgAddress();
    var oracles_info_old: slice = unpacked_marked_config.load_bits_refs(33, 1);
    var tokens_keys: dict = unpacked_marked_config.loadDict();
    var asset_dynamics_collection: dict = ds.loadDict();

    var supervisor: slice = in_msg_body.loadMsgAddress();
    var borrow_cap_dict: dict = in_msg_body.loadDict();
    var oracles_info: dict = in_msg_body.loadRef();

    var new_assets_config: dict = createEmptyDict();
    var (asset_id: int, asset_config: slice, flag: int) = asset_config_collection.evaaFirst(256);
    while (flag != 0) {
        var jw_address_hash: int = asset_config.loadUint(256);
        var decimals: int = asset_config.loadUint(8);

        var asset_config_params_packed: dict = asset_config.loadRef();
        var asset_config_params: slice = asset_config_params_packed!.beginParse();

        var collateral_factor: int = asset_config_params.loadUint(16);
        var liquidation_threshold: int = asset_config_params.loadUint(16);
        var liquidation_bonus: int = asset_config_params.loadUint(16);
        var base_borrow_rate: int = asset_config_params.loadUint(64);
        var borrow_rate_slope_low: int = asset_config_params.loadUint(64);
        var borrow_rate_slope_high: int = asset_config_params.loadUint(64);
        var supply_rate_slope_low: int = asset_config_params.loadUint(64);
        var supply_rate_slope_high: int = asset_config_params.loadUint(64);
        var target_utilization: int = asset_config_params.loadUint(64);
        var origination_fee: int = asset_config_params.loadUint(64);
        var dust: int = asset_config_params.loadUint(64);
        var max_total_supply: int = asset_config_params.loadUint(64);
        var reserve_factor: int = asset_config_params.loadUint(16);
        var liquidation_reserve_factor: int = asset_config_params.loadUint(16);
        var min_principal_for_rewards: int = asset_config_params.loadUint(64);
        var base_tracking_supply_speed: int = asset_config_params.loadUint(64);
        var base_tracking_borrow_speed: int = asset_config_params.loadUint(64);

        var borrow_cap: int = -1;
        var (borrow_cap_slice: slice, is_found: int) = borrow_cap_dict.evaaGet(256, asset_id);
        if (is_found != 0) {
            borrow_cap = borrow_cap_slice.loadInt(64);
        }

        var he_category: int = 0;
        var he_collateral_factor: int = collateral_factor;
        var he_liquidation_threshold: int = liquidation_threshold;

        var packed_config: dict = pack_asset_config(
            jw_address_hash,
            decimals,
            collateral_factor,
            liquidation_threshold,
            liquidation_bonus,
            base_borrow_rate,
            borrow_rate_slope_low,
            borrow_rate_slope_high,
            supply_rate_slope_low,
            supply_rate_slope_high,
            target_utilization,
            origination_fee,
            dust,
            max_total_supply,
            reserve_factor,
            liquidation_reserve_factor,
            min_principal_for_rewards,
            base_tracking_supply_speed,
            base_tracking_borrow_speed,
            borrow_cap,
            he_category,
            he_collateral_factor,
            he_liquidation_threshold,
        );

        new_assets_config.evaaSet(
            256,
            asset_id,
            packed_config!.beginParse(),
        );

        (asset_id, asset_config, flag) = asset_config_collection.evaaNext(256, asset_id);
    }

    var new_asset_dynamics_collection: dict = createEmptyDict();

    {
        var (
            asset_id: int,
            asset_dynamics: slice,
            flag: int,
        ) = asset_dynamics_collection.evaaFirst(256);
        while (flag != 0) {
            var asset_s_rate: int = asset_dynamics.load_sb_rate();
            var asset_b_rate: int = asset_dynamics.load_sb_rate();
            var total_supply_principal: int = asset_dynamics.load_principal();
            var total_borrow_principal: int = asset_dynamics.load_principal();
            var last_accrual: int = asset_dynamics.load_timestamp();
            var token_balance: int = asset_dynamics.load_balance();
            var tracking_supply_index: int = asset_dynamics.load_tracking_index();
            var tracking_borrow_index: int = asset_dynamics.load_tracking_index();
            var awaited_supply: int = asset_dynamics.load_balance();

            var asset_dynamics_new: dict = pack_asset_dynamics(
                asset_s_rate,
                asset_b_rate,
                total_supply_principal,
                total_borrow_principal,
                last_accrual,
                token_balance,
                tracking_supply_index,
                tracking_borrow_index,
                awaited_supply,
            );

            new_asset_dynamics_collection.evaaSet(256, asset_id, asset_dynamics_new!.beginParse());

            (asset_id, asset_dynamics, flag) = asset_dynamics_collection.evaaNext(256, asset_id);
        }
    }

    `master::storage::save`(
        meta,
        new_upgrade_config,
        new_assets_config,
        if_active,
        oracles_info,
        admin,
        tokens_keys,
        new_asset_dynamics_collection,
        supervisor,
    );

    return in_msg_body;
}

@method_id(0x137)
fun on_upgrade(my_balance: int, msg_value: int, in_msg_full: dict, in_msg_body: slice): slice {
    var ds: slice = contract.getData()!.beginParse();
    var meta: dict = ds.loadRef();
    var upgrade_config: dict = ds.loadRef();
    var (
        master_version: int,
        user_version: int,
        timeout: int,
        update_time: int,
        freeze_time: int,
        user_code: dict,
        new_master_code: dict,
        new_user_code: dict,
    ) = unpack_upgrade_config(upgrade_config);

    if (!(new_master_code == null)) {
        master_version += 1;
    }
    if (!(new_user_code == null)) {
        user_version += 1;
        user_code = new_user_code;
    }
    var new_upgrade_config: dict = pack_upgrade_config(
        master_version,
        user_version,
        timeout,
        0,
        0,
        user_code,
        null,
        null,
    );

    return on_upgrade_after_v7(my_balance, msg_value, in_msg_full, in_msg_body, new_upgrade_config);
}

fun submit_upgrade_process(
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
    assert (is_slice_data_equal(sender_address, admin)) throw ERROR_MESSAGE_NOT_FROM_ADMIN;
    var (
        master_version: int,
        user_version: int,
        timeout: int,
        update_time: int,
        freeze_time: int,
        user_code: dict,
        new_master_code: dict,
        new_user_code: dict,
    ) = unpack_upgrade_config(upgrade_config);
    assert (
        !((new_master_code == null) & (new_user_code == null))
    ) throw ERROR_UPGRADE_NOT_ALLOWED_NEW_CODE_IS_EMPTY;
    assert (blockchain.now() > update_time) throw ERROR_UPGRADE_NOT_ALLOWED_TOO_EARLY_UPDATE;
    assert (!(freeze_time < 1)) throw ERROR_UPGRADE_NOT_ALLOWED_FREEZE_TOO_SHORT;
    assert (
        (blockchain.now() - freeze_time) > `constants::upgrade_freeze_time`
    ) throw ERROR_UPGRADE_NOT_ALLOWED_TOO_EARLY_FREEZE;
    if (!(new_master_code == null)) {
        master_version += 1;
    }
    if (!(new_user_code == null)) {
        user_version += 1;
        user_code = new_user_code;
    }
    var new_upgrade_config: dict = pack_upgrade_config(
        master_version,
        user_version,
        timeout,
        0,
        0,
        user_code,
        null,
        null,
    );

    var old_code: dict = get_code();
    var old_store: dict = contract.getData();

    if (!(new_master_code == null)) {
        contract.setCodePostponed(new_master_code);
        setTvmRegisterC3(transformSliceToContinuation(new_master_code!.beginParse()));
    }

    on_upgrade_after_v7(my_balance, msg_value, in_msg_full, in_msg_body, new_upgrade_config);

    var new_store: dict = contract.getData();

    var log_data: dict = beginCell()
        .storeUint(`log::submit_upgrade`, 8)
        .storeUint(blockchain.now(), 32)
        .storeRef(
            beginCell()
                .storeRef(upgrade_config!)
                .storeRef(old_code!)
                .storeRef(old_store!)
                .endCell(),
        )
        .storeRef(
            beginCell()
                .storeRef(new_upgrade_config!)
                .storeRef(new_master_code!)
                .storeRef(new_store!)
                .endCell(),
        )
        .endCell();
    emit_log_simple(log_data);

    dispatchUpgrade(
        my_balance,
        msg_value,
        in_msg_full,
        beginCell()
            .store_op_code(OP_DO_DATA_CHECKS)
            .store_query_id(query_id)
            .endCell()!
            .beginParse(),
    );
    return;
}

fun cancel_upgrade_process(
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
    assert (is_slice_data_equal(sender_address, admin)) throw ERROR_MESSAGE_NOT_FROM_ADMIN;
    var (
        master_version: int,
        user_version: int,
        timeout: int,
        update_time: int,
        freeze_time: int,
        user_code: dict,
        new_master_code: dict,
        new_user_code: dict,
    ) = unpack_upgrade_config(upgrade_config);
    var new_upgrade_config: dict = pack_upgrade_config(
        master_version,
        user_version,
        timeout,
        0,
        0,
        user_code,
        null,
        null,
    );

    var log_data: dict = beginCell()
        .storeUint(`log::cancel_upgrade`, 8)
        .storeUint(blockchain.now(), 32)
        .storeRef(upgrade_config!)
        .storeRef(new_upgrade_config!)
        .endCell();
    emit_log_simple(log_data);

    `master::storage::save`(
        meta,
        new_upgrade_config,
        asset_config_collection,
        -1,
        oracles_info,
        admin,
        tokens_keys,
        asset_dynamics_collection,
        supervisor,
    );
    return;
}

fun idle_master_process(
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
    var (target_address: slice, subaccount_id: int) = parse_idle_master_message(in_msg_body);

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

    send_message_to_evaa_user_sc(
        BLANK_CODE(),
        user_version,
        user_code,
        target_address,
        pack_idle_user_message(
            query_id,
            sender_address,
            subaccount_id,
        ),
        `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
        subaccount_id,
    );
    return;
}

fun add_new_token_process(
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
    assert (is_slice_data_equal(sender_address, admin)) throw ERROR_MESSAGE_NOT_FROM_ADMIN;
    var asset_key_slice: slice = in_msg_body.preloadBits(256);
    var asset_key: int = in_msg_body.loadUint(256);
    var new_asset_config: dict = in_msg_body.loadRef();
    var new_asset_dynamics: dict = in_msg_body.loadRef();
    in_msg_body.assertEnd();

    var new_asset_config_slice: slice = new_asset_config!.beginParse();
    var jw_address_hash: int = new_asset_config_slice.preloadUint(256);

    var (_, flag1: int) = asset_config_collection.is_udict_set_get(
        256,
        asset_key,
        new_asset_config_slice,
    );
    var (_, flag2: int) = asset_dynamics_collection.is_udict_set_get(
        256,
        asset_key,
        new_asset_dynamics!.beginParse(),
    );
    var (_, flag3: int) = tokens_keys.is_udict_set_get(256, jw_address_hash, asset_key_slice);
    assert ((flag1 | flag2 | flag3) == 0) throw ERROR_ALREADY_EXISTS;

    var log_data: dict = beginCell()
        .storeUint(`log::add_new_token`, 8)
        .storeUint(blockchain.now(), 32)
        .storeRef(new_asset_config!)
        .storeRef(new_asset_dynamics!)
        .storeRef(asset_config_collection!)
        .storeRef(asset_dynamics_collection!)
        .endCell();
    emit_log_simple(log_data);

    `master::storage::save`(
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

    dispatchUpgrade(
        my_balance,
        msg_value,
        in_msg_full,
        beginCell()
            .store_op_code(OP_DO_DATA_CHECKS)
            .store_query_id(query_id)
            .endCell()!
            .beginParse(),
    );

    return;
}

fun set_new_supervisor_process(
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
    assert (is_slice_data_equal(sender_address, admin)) throw ERROR_MESSAGE_NOT_FROM_ADMIN;

    var new_supervisor: slice = in_msg_body.loadMsgAddress();
    assert (is_valid_address(new_supervisor) != 0) throw ERROR_INVALID_ADDRESS_PROVIDED;

    `master::storage::save`(
        meta,
        upgrade_config,
        asset_config_collection,
        if_active,
        oracles_info,
        admin,
        tokens_keys,
        asset_dynamics_collection,
        new_supervisor,
    );

    return;
}

fun do_data_checks_process(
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
    (
        _,
        _,
        _,
        _,
        _,
        _,
        _,
        _,
    ) = unpack_upgrade_config(upgrade_config);

    assert (is_valid_address(admin) != 0) throw ERROR_INVALID_DATA + 0x01;

    var pyth_address: slice = beginCell().endCell()!.beginParse();
    var pyth_to_evaa_dict: dict = null;
    var evaa_ref_dict: dict = null;
    var ttl: int = 0;

    try {
        var feeds_data: dict;
        (
            pyth_address,
            feeds_data,
            ttl,
            _,
            _,
            _,
        ) = parse_oracles_info(oracles_info!.beginParse());
        var feeds_data_slice: slice = feeds_data!.beginParse();
        pyth_to_evaa_dict = feeds_data_slice.loadDict();
        evaa_ref_dict = feeds_data_slice.loadDict();
        feeds_data_slice.assertEnd();
    } catch {
        throw ERROR_INVALID_DATA + 0x2;
    }

    assert (is_valid_address(pyth_address) != 0) throw ERROR_INVALID_DATA + 0x3;
    assert (!(pyth_to_evaa_dict.evaaEmpty())) throw ERROR_INVALID_DATA + 0x4;
    assert (ttl > 0) throw ERROR_INVALID_DATA + 0x5;

    var (asset_id: int, asset_config: slice, flag: int) = asset_config_collection.evaaFirst(256);
    assert (flag != 0) throw ERROR_INVALID_DATA + 0x22;

    var (
        dyn_asset_id: int,
        asset_dynamics: slice,
        dyn_flag: int,
    ) = asset_dynamics_collection.evaaFirst(256);
    assert (dyn_flag != 0) throw ERROR_INVALID_DATA + 0x32;

    assert (asset_id == dyn_asset_id) throw ERROR_INVALID_DATA + 0x41;

    var assets_count: int = 0;

    while (flag != 0) {
        assets_count += 1;

        var (
            jw_address_hash: int,
            decimals: int,
            collateral_factor: int,
            liquidation_threshold: int,
            liquidation_bonus: int,
            base_borrow_rate: int,
            borrow_rate_slope_low: int,
            borrow_rate_slope_high: int,
            supply_rate_slope_low: int,
            supply_rate_slope_high: int,
            target_utilization: int,
            origination_fee: int,
            dust_value: int,
            max_total_supply: int,
            reserve_factor: int,
            liquidation_reserve_factor: int,
            min_principal_for_rewards: int,
            base_tracking_supply_speed: int,
            base_tracking_borrow_speed: int,
            borrow_cap: int,
            he_category: int,
            he_collateral_factor: int,
            he_liquidation_threshold: int,
        ) = unpack_asset_config(asset_config);

        assert (
            (0 <= collateral_factor) & (collateral_factor <= liquidation_threshold) &
            (liquidation_threshold <= 10000)
        ) throw ERROR_INVALID_DATA + 0x23;
        assert ((liquidation_bonus >= 10000)) throw ERROR_INVALID_DATA + 0x24;
        assert (
            (liquidation_reserve_factor <= `constants::reserve_liquidation_scale`)
        ) throw ERROR_INVALID_DATA + 0x25;
        assert ((reserve_factor <= `constants::reserve_scale`)) throw ERROR_INVALID_DATA + 0x26;

        assert (
            (origination_fee <= `constants::origination_fee_scale`)
        ) throw ERROR_INVALID_DATA + 0x27;

        assert (
            (collateral_factor <= he_collateral_factor) &
            (liquidation_threshold <= he_liquidation_threshold) &
            (he_collateral_factor <= he_liquidation_threshold) &
            (he_liquidation_threshold <= 10000)
        ) throw ERROR_INVALID_DATA + 0x28;

        if (he_category == 0) {
            assert (
                (he_collateral_factor == collateral_factor) &
                (liquidation_threshold == he_liquidation_threshold)
            ) throw ERROR_INVALID_DATA + 0x29;
        }

        var (
            asset_s_rate: int,
            asset_b_rate: int,
            total_supply_principal: int,
            total_borrow_principal: int,
            last_accrual: int,
            token_balance: int,
            tracking_supply_index: int,
            tracking_borrow_index: int,
            awaited_supply: int,
        ) = unpack_asset_dynamics(asset_dynamics);

        var (token_id: slice, ti_found: int) = tokens_keys.evaaGet(256, jw_address_hash);
        assert (ti_found != 0) throw ERROR_INVALID_DATA + 0x51;
        var ti_asset_id: int = token_id.load_asset_id();
        assert (ti_asset_id == asset_id) throw ERROR_INVALID_DATA + 0x52;

        (asset_id, asset_config, flag) = asset_config_collection.evaaNext(256, asset_id);
        (dyn_asset_id, asset_dynamics, dyn_flag) = asset_dynamics_collection.evaaNext(
            256,
            dyn_asset_id,
        );

        assert (flag == dyn_flag) throw ERROR_INVALID_DATA + 0x42;
        if (flag != 0) {
            assert (asset_id == dyn_asset_id) throw ERROR_INVALID_DATA + 0x43;
        }
    }

    var tk_count: int = 0;
    var (token_key: int, _, tk_flag: int) = tokens_keys.evaaFirst(256);
    while (tk_flag != 0) {
        tk_count += 1;
        (token_key, _, tk_flag) = tokens_keys.evaaNext(256, token_key);
    }

    assert (tk_count == assets_count) throw ERROR_INVALID_DATA + 0x50;

    return;
}
