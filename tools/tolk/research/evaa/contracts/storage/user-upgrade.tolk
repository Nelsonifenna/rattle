// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "@stdlib/tvm-dicts"
import "../data/universal-dict"

@method_id(0x153)
fun `user::upgrade::pack_universal_storage`(
    master_address: slice,
    owner_address: slice,
    user_principals: dict,
    state: int,
    tracking_supply_index: int,
    tracking_borrow_index: int,
    dutch_auction_start_timestamp: int,
    backup_cell: dict,
): dict {
    var storage: dict = createEmptyDict();
    return storage;
}

@method_id(0x1561)
fun `user::upgrade::pack_universal_storage_after_v6`(
    master_address: slice,
    owner_address: slice,
    user_principals: dict,
    state: int,
    user_rewards: dict,
    backup_cell_1: dict,
    backup_cell_2: dict,
): dict {
    var storage: dict = createEmptyDict();
    return storage;
}
