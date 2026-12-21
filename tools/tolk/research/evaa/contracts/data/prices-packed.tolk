import "@stdlib/tvm-dicts"
import "oracles-info"

import "../constants/errors"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"

import "../storage/master-storage"
import "../plugins/pyth/constants"
import "../plugins/pyth/parse_price_feeds"

const max_timestamp_delta = 180

const `exotic_cell_type::merkle_proof` = 3

const `int::max` = 0xffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff

fun `prices_packed:get`(prices_packed: dict, asset_id: int): int {
    var (price_packed: slice, _) = prices_packed.evaaGet(256, asset_id);
    var result: int = price_packed.loadCoins();
    price_packed.assertEnd();
    return result;
}

fun `is_prices_packed:get`(prices_packed: dict, asset_id: int): int {
    var (price_packed: slice, found: int) = prices_packed.evaaGet(256, asset_id);
    if (found == 0) {
        return -1;
    }
    var result: int = price_packed.loadCoins();
    price_packed.assertEnd();
    return result;
}

fun unpack_pyth_price(price_item: slice): (int, int) {
    var price: int = price_item.loadInt(64);
    var timestamp: int = price_item.loadUint(64);
    price_item.assertEnd();
    return (price, timestamp);
}

fun pack_compressed_price(price: int): slice {
    return beginCell().storeCoins(price).endCell()!.beginParse();
}

fun `packed_price:parse_check`(
    price_feeds_cell: dict,
    feeds_data: dict,
    requested_ref_tokens: dict,
    price_ttl: int,
): (dict, int) {
    var evaa_prices_dict: dict = createEmptyDict();

    var (pyth_feeds_dict: dict, pyth_ids_tuple: tuple) = parse_pyth_price_data(price_feeds_cell);

    var (pyth_to_evaa_ids, allowed_ref_tokens) = parse_feeds_data(feeds_data);

    var count: int = 0;
    while (count < pyth_ids_tuple.size()) {
        var pyth_original_id: int = pyth_ids_tuple.get(count) as int;
        count += 1;
        var (error: int, evaa_feed_id: int, evaa_price: int, timestamp: int) = calculate_evaa_price(
            pyth_feeds_dict,
            pyth_original_id,
            pyth_to_evaa_ids,
        );
        if (error != 0) {
            return (null, error);
        }
        if (!(evaa_price > 0)) {
            return (null, ERROR_PRICES_NOT_POSITIVE);
        }

        if (blockchain.now() > timestamp + price_ttl) {
            return (null, ERROR_PRICES_INCORRECT_TIMESTAMP);
        }

        evaa_prices_dict.evaaSet(256, evaa_feed_id, pack_compressed_price(evaa_price));
    }

    if (!(requested_ref_tokens.evaaEmpty() | allowed_ref_tokens.evaaEmpty())) {
        var (ref_token_id: int, _, success: int) = requested_ref_tokens.evaaFirst(256);
        while (success != 0) {
            var (referred_token_slice: slice, is_found: int) = allowed_ref_tokens.evaaGet(
                256,
                ref_token_id,
            );
            if (is_found == 0) {
                return (null, ERROR_REF_TOKEN_NOT_ALLOWED);
            }

            var referred_token_id: int = referred_token_slice.loadUint(256);
            referred_token_slice.assertEnd();

            var referred_value: slice;
            (referred_value, is_found) = evaa_prices_dict.evaaGet(256, referred_token_id);
            if (is_found == 0) {
                return (null, ERROR_REF_TOKEN_NO_REFERRED_VALUE);
            }

            evaa_prices_dict.evaaSet(256, ref_token_id, referred_value);

            (ref_token_id, _, success) = requested_ref_tokens.evaaNext(256, ref_token_id);
        }
    }

    return (evaa_prices_dict, 0);
}
