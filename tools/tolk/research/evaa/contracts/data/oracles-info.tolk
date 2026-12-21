// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"

fun parse_oracles_info(oracles_info: slice): (
    slice,
    dict,
    int,
    int,
    int,
    int,
) {
    var pyth_address: slice = oracles_info.loadMsgAddress();
    var feeds_data: dict = oracles_info.loadRef();
    var prices_ttl: int = oracles_info.loadUint(32);
    var pyth_compute_base_gas: int = oracles_info.loadUint(64);
    var pyth_compute_per_update_gas: int = oracles_info.loadUint(64);
    var pyth_single_update_fee: int = oracles_info.loadUint(64);
    oracles_info.assertEnd();
    return (
        pyth_address,
        feeds_data,
        prices_ttl,
        pyth_compute_base_gas,
        pyth_compute_per_update_gas,
        pyth_single_update_fee,
    );
}

fun parse_feeds_data(feeds_data: dict): (dict, dict) {
    var feeds_slice: slice = feeds_data!.beginParse();
    var pyth_to_evaa_map: dict = feeds_slice.loadDict();
    var evaa_refs: dict = feeds_slice.loadDict();
    feeds_slice.assertEnd();
    return (pyth_to_evaa_map, evaa_refs);
}
