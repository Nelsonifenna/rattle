import "@stdlib/gas-payments"
import "@stdlib/tvm-dicts"
import "tx-utils"

// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "utils"

import "../constants/constants"

import "../constants/errors"

import "../constants/fees"

import "../constants/op-codes"
import "../data/basic-types"
import "../data/oracles-info"

import "../data/prices-packed"
import "../external/constants"

import "../plugins/pyth/errors"
import "../plugins/pyth/op_codes"
import "../plugins/pyth/parse_price_feeds"
import "../plugins/pyth/pyth_request"

fun if_active_process(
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
): int {
    if (!is_slice_data_equal(sender_address, admin)) {
        var op: int = in_msg_body.load_op_code();

        if (
            (op == OP_SUPPLY_MASTER) | (op == OP_LIQUIDATE_MASTER) |
            (op == OP_SUPPLY_WITHDRAW_MASTER_WITHOUT_PRICES) |
            (op == OP_IDLE_MASTER)
        ) {
            var query_id: int = in_msg_body.load_query_id();

            send_message(
                sender_address,
                0,
                beginCell()
                    .store_op_code(ERROR_DISABLED)
                    .store_query_id(query_id)
                    .storeRef(in_msg_full!)
                    .endCell(),
                `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
            );
            return `ret::stop_execution`;
        } else if (op == `jetton_op::transfer_notification`) {
            var (_, f: int) = tokens_keys.evaaGet(256, addr_hash);
            assert (f != 0) throw ERROR_RECEIVED_UNSUPPORTED_JETTON;

            var query_id: int = in_msg_body.load_query_id();
            var jetton_amount: int = in_msg_body.loadCoins();
            var initial_sender: slice = in_msg_body.loadMsgAddress();
            if (!is_slice_data_equal(initial_sender, admin)) {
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
                        .store_op_code(ERROR_DISABLED)
                        .store_query_id(query_id)
                        .storeRef(in_msg_full!)
                        .endCell(),
                    forward_ton_amount,
                );
                return `ret::stop_execution`;
            }
        } else if (op == OP_PYTH_PARSE_PRICE_FEED_UPDATES) {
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

            if ((~is_equal_msg_addr(pyth_sender, currentAddressSlice())) != 0) {
                send_message(
                    pyth_sender,
                    0,
                    beginCell()
                        .store_op_code(ERROR_DISABLED)
                        .store_query_id(query_id)
                        .storeRef(in_msg_full!)
                        .endCell(),
                    `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`,
                );
                return `ret::stop_execution`;
            }
        }
    }
    return `ret::continue_execution`;
}
