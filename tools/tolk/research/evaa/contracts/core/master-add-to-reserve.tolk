import "@stdlib/tvm-dicts"
import "../constants/constants"
import "../constants/errors"
import "../constants/fees"

import "../data/asset-dynamics-packer"

// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../data/basic-types"

import "../external/constants"

import "../storage/master-storage"


fun add_to_reserve_jetton_process(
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
    jetton_op_code: int,
    query_id: int,
    jetton_amount: int,
    initial_sender: slice,
    user_version: int,
    user_code: dict,
) {
    var (token_id: slice, found: int) = tokens_keys.evaaGet(256, addr_hash);

    var asset_id: int = token_id.load_asset_id();

    var (
        s_rate: int,
        b_rate: int,
        total_supply_principal: int,
        total_borrow_principal: int,
        last_accrual: int,
        token_balance: int,
        tracking_supply_index: int,
        tracking_borrow_index: int,
        awaited_supply: int,
    ) = `asset_dynamics_collection:get_unpacked`(asset_dynamics_collection, asset_id);

    asset_dynamics_collection.`asset_dynamics_collection:set_packed`(
        asset_id,
        s_rate,
        b_rate,
        total_supply_principal,
        total_borrow_principal,
        last_accrual,
        token_balance + jetton_amount,
        tracking_supply_index,
        tracking_borrow_index,
        awaited_supply,
    );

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

fun add_to_reserve_process(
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
    var (_, is_ton_supported: int) = asset_config_collection.evaaGet(
        256,
        `constants::ton_asset_id`,
    );
    assert ((~is_ton_supported) == 0) throw ERROR_TON_UNSUPPORTED;

    var add_to_reserve_amount_final: int = msg_value - `fee::incoming_asset`;

    assert (!(add_to_reserve_amount_final <= 0)) throw ERROR_ADD_TO_RESERVE_NOT_ENOUGH_FEES;

    var (
        s_rate: int,
        b_rate: int,
        total_supply_principal: int,
        total_borrow_principal: int,
        last_accrual: int,
        token_balance: int,
        tracking_supply_index: int,
        tracking_borrow_index: int,
        awaited_supply: int,
    ) = `asset_dynamics_collection:get_unpacked`(
        asset_dynamics_collection,
        `constants::ton_asset_id`,
    );

    asset_dynamics_collection.`asset_dynamics_collection:set_packed`(
        `constants::ton_asset_id`,
        s_rate,
        b_rate,
        total_supply_principal,
        total_borrow_principal,
        last_accrual,
        token_balance + add_to_reserve_amount_final,
        tracking_supply_index,
        tracking_borrow_index,
        awaited_supply,
    );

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
