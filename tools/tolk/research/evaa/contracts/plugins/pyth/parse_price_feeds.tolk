import "@stdlib/tvm-dicts"
import "constants"
import "errors"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../../external/constants"


fun unpack_price_map_item(pyth_to_evaa_ids: dict, pyth_feed_id: int): (int, int, int) {
    var (evaa_feed_slice: slice, is_found: int) = pyth_to_evaa_ids.evaaGet(256, pyth_feed_id);
    if (~is_found != 0) {
        return (ERROR_UNSUPPORTED_PRICE_ID, 0, 0);
    }

    var pyth_multiplier_feed_id: int = 0;
    var evaa_feed_id: int = evaa_feed_slice.loadUint(256);
    if (evaa_feed_slice.remainingBitsCount() > 0) {
        pyth_multiplier_feed_id = evaa_feed_slice.loadUint(256);
    }
    evaa_feed_slice.assertEnd();

    return (0, evaa_feed_id, pyth_multiplier_feed_id);
}

fun parse_pyth_price_data(price_feeds_cell: dict): (dict, tuple) {
    var pyth_feeds_dict: dict = createEmptyDict();
    var pyth_ids_tuple: tuple = createEmptyTuple();

    while (!(price_feeds_cell == null)) {
        var price_feeds_slice: slice = price_feeds_cell!.beginParse();
        var pyth_price_feed_id: int = price_feeds_slice.loadUint(256);
        var price_data: dict = price_feeds_slice.loadRef();
        var price_data_slice: slice = price_data!.beginParse();
        var current_price_cell: dict = price_data_slice.loadRef();

        pyth_feeds_dict.evaaSet(256, pyth_price_feed_id, current_price_cell!.beginParse());
        pyth_ids_tuple.push(pyth_price_feed_id);

        if (price_feeds_slice.isEndOfRefs()) {
            price_feeds_cell = null;
        } else {
            price_feeds_cell = price_feeds_slice.loadRef();
        }
    }

    return (pyth_feeds_dict, pyth_ids_tuple);
}

fun unpack_pyth_data_item(pyth_feeds_dict: dict, pyth_feed: int): (int, int, int, int, int) {
    var (current_price_slice: slice, is_found: int) = pyth_feeds_dict.evaaGet(256, pyth_feed);
    if (~is_found != 0) {
        return (0, 0, 0, 0, 0);
    }

    var price: int = current_price_slice.loadInt(64);
    var conf: int = current_price_slice.loadUint(64);
    var expo: int = current_price_slice.loadInt(32);
    var timestamp: int = current_price_slice.loadUint(64);
    var scale: int = fast_dec_pow(0 - expo);
    current_price_slice.assertEnd();

    return (is_found, price, conf, scale, timestamp);
}

fun calculate_referred_price(
    price_original: int,
    scale_original: int,
    price_referred: int,
    scale_referred: int,
): int {
    return price_referred * `evaa::price_scale` / scale_referred * price_original / scale_original;
}

fun calculate_evaa_price(pyth_feeds_dict: dict, pyth_original_id: int, pyth_to_evaa_ids: dict): (
    int,
    int,
    int,
    int,
) {
    var (
        is_found_original: int,
        price_original: int,
        _,
        scale_original: int,
        timestamp_original: int,
    ) = unpack_pyth_data_item(pyth_feeds_dict, pyth_original_id);

    if (~is_found_original != 0) {
        return (ERROR_NOT_SAVED_PRICE_ID, 0, 0, 0);
    }

    var (error: int, evaa_feed_id: int, pyth_multiplier_id: int) = unpack_price_map_item(
        pyth_to_evaa_ids,
        pyth_original_id,
    );
    if (error != 0) {
        return (error, 0, 0, 0);
    }
    if (~pyth_multiplier_id != 0) {
        var evaa_price: int = mulDivFloor(price_original, `evaa::price_scale`, scale_original);
        return (0, evaa_feed_id, evaa_price, timestamp_original);
    }

    var (
        is_found_referred: int,
        price_referred: int,
        _,
        scale_referred: int,
        timestamp_referred: int,
    ) = unpack_pyth_data_item(pyth_feeds_dict, pyth_multiplier_id);
    if (~is_found_referred != 0) {
        return (ERROR_REFERRED_PRICE_ID_NOT_FOUND, 0, 0, 0);
    }

    var timestamp: int = min(timestamp_original, timestamp_referred);
    var evaa_price: int = calculate_referred_price(
        price_original,
        scale_original,
        price_referred,
        scale_referred,
    );

    return (0, evaa_feed_id, evaa_price, timestamp);
}

fun parse_price_feed_updates_response(response: slice): (int, dict, slice, dict) {
    var num_price_feeds: int = response.loadUint(8);
    var price_feeds_cell: dict = response.loadRef();
    var initial_sender: slice = response.loadMsgAddress();
    var custom_payload: dict = response.loadRef();
    response.assertEnd();
    return (num_price_feeds, price_feeds_cell, initial_sender, custom_payload);
}
