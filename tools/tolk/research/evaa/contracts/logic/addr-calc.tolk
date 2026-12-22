import "@stdlib/tvm-dicts"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"

import "../external/ton"
import "../storage/user-storage"

fun pack_state_init(code: dict, data: dict): dict {
    return beginCell().storeUint(0, 2).storeDict(code).storeDict(data).storeUint(0, 1).endCell();
}

fun calculate_address(state_init: dict): slice {
    var wc: int = get_current_workchain();
    return beginCell()
        .storeUint(4, 3)
        .storeInt(wc, 8)
        .storeUint(state_init!.hash(), 256)
        .endCell()!
        .beginParse();
}

fun calc_address_from_hash(addr_hash: int): slice {
    var wc: int = get_current_workchain();
    return beginCell()
        .storeUint(4, 3)
        .storeInt(wc, 8)
        .storeUint(addr_hash, 256)
        .endCell()!
        .beginParse();
}

fun calc_master_wallet_address_from_asset_id(asset_id: int, token_keys: dict): slice? {
    var (wallet_address_hash: int, data: slice, flag: int) = token_keys.evaaFirst(256);
    while (flag != 0) {
        var ticker_hash: int = data.loadUint(256);
        if (ticker_hash == asset_id) {
            return calc_address_from_hash(wallet_address_hash);
        }

        (wallet_address_hash, data, flag) = token_keys.evaaNext(256, wallet_address_hash);
    }
    return null;
}

fun `platform::calculate_blank_state_init`(
    blank_code: dict,
    platform_address: slice,
    owner_address: slice,
    type_id: int,
    subaccount_id: int,
): dict {
    var data = beginCell()
        .storeSlice(platform_address)
        .storeSlice(owner_address)
        .storeUint(type_id, 8)
        .storeUint(0, 1);

    if (subaccount_id != 0) {
        data = data.storeInt(subaccount_id, 16);
    }

    return pack_state_init(
        blank_code,
        data.endCell(),
    );
}

fun calculate_user_init_data(code_version: int, owner_address: slice): dict {
    return `user::storage::pack_init`(
        code_version,
        currentAddressSlice(),
        owner_address,
        createEmptyDict(),
        `user_state::free`,
    );
}

fun calculate_user_state_init(blank_code: dict, owner_address: slice, subaccount_id: int): dict {
    return `platform::calculate_blank_state_init`(
        blank_code,
        currentAddressSlice(),
        owner_address,
        0,
        subaccount_id,
    );
}

fun calculate_user_address(blank_code: dict, owner_address: slice, subaccount_id: int): slice {
    return calculate_address(calculate_user_state_init(blank_code, owner_address, subaccount_id));
}
