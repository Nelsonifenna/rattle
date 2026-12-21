import "@stdlib/gas-payments"

import "op_codes"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../../external/constants"


fun calculate_pyth_update_fee(
    compute_base_gas: int,
    compute_per_update_gas: int,
    single_update_fee: int,
    feeds_len: int,
): int {
    var commission: int = single_update_fee * feeds_len;
    var compute_gas_estimate: int = compute_base_gas + feeds_len * compute_per_update_gas;
    var compute_fee: int = calculateGasFee(0, compute_gas_estimate);
    return commission + compute_fee;
}

fun parse_pyth_response_error(s: slice): (int, int, dict) {
    var error_code: int = s.loadUint(32);
    var operation_code: int = s.loadUint(32);
    var custom_payload: dict = s.loadRef();
    s.assertEnd();
    return (error_code, operation_code, custom_payload);
}

fun parse_operation_payload(custom_payload: dict): (int, int, slice) {
    var s: slice = custom_payload!.beginParse();
    var op_code: int = s.loadUint(32);
    var query_id: int = s.load_query_id();
    var operation_payload: dict = s.loadRef();
    s.assertEnd();
    return (op_code, query_id, operation_payload!.beginParse());
}

fun request_price_feeds(
    pyth_address: slice,
    publish_gap: int,
    max_staleness: int,
    price_update_data: dict,
    target_pyth_feeds: dict,
    operation_payload: dict,
) {
    var min_publish_time: int = blockchain.now() - publish_gap;
    var max_publish_time: int = blockchain.now() + max_staleness;

    var msg: dict = beginCell()
        .storeUint(0x18, 6)
        .storeSlice(pyth_address)
        .storeCoins(0)
        .storeUint(0, 1 + 4 + 4 + 64 + 32 + 1 + 1)
        .storeUint(OP_PYTH_PARSE_PRICE_FEED_UPDATES, 32)
        .storeRef(price_update_data!)
        .storeRef(target_pyth_feeds!)
        .storeUint(min_publish_time, 64)
        .storeUint(max_publish_time, 64)
        .storeSlice(currentAddressSlice())
        .storeRef(operation_payload!)
        .endCell();

    sendRawMessage(msg, `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE`);
}
