import "@stdlib/tvm-dicts"
import "basic-types"
import "../constants/errors"

// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"


fun pack_asset_dynamics(
    s_rate: int,
    b_rate: int,
    total_supply_principal: int,
    total_borrow_principal: int,
    last_accrual: int,
    token_balance: int,
    tracking_supply_index: int,
    tracking_borrow_index: int,
    awaited_supply: int,
): dict {
    assert (!(total_supply_principal < 0)) throw `ERROR_SYS::INTEGER_OUT_OF_EXPECTED_RANGE`;
    assert (!(total_borrow_principal < 0)) throw `ERROR_SYS::INTEGER_OUT_OF_EXPECTED_RANGE`;
    return beginCell()
        .store_sb_rate(s_rate)
        .store_sb_rate(b_rate)
        .store_principal(total_supply_principal)
        .store_principal(total_borrow_principal)
        .store_timestamp(last_accrual)
        .store_balance(token_balance)
        .store_tracking_index(tracking_supply_index)
        .store_tracking_index(tracking_borrow_index)
        .store_balance(awaited_supply)
        .endCell();
}

fun unpack_asset_dynamics(asset_dynamics: slice): (
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
) {
    var asset_s_rate: int = asset_dynamics.load_sb_rate();
    var asset_b_rate: int = asset_dynamics.load_sb_rate();

    var total_supply_principal: int = asset_dynamics.load_principal();
    var total_borrow_principal: int = asset_dynamics.load_principal();
    var last_accrual: int = asset_dynamics.load_timestamp();
    var token_balance: int = asset_dynamics.load_balance();
    var tracking_supply_index: int = asset_dynamics.load_tracking_index();
    var tracking_borrow_index: int = asset_dynamics.load_tracking_index();
    var awaited_supply: int = asset_dynamics.load_balance();

    return (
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
}

fun `asset_dynamics_collection:get_unpacked`(
    asset_dynamics_collection: dict,
    asset_id: int,
): (
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
    int,
) {
    var (asset_dynamics: slice, _) = asset_dynamics_collection.evaaGet(256, asset_id);
    return unpack_asset_dynamics(asset_dynamics);
}

fun dict.`asset_dynamics_collection:set_packed`(
    mutate self,
    asset_id: int,
    s_rate: int,
    b_rate: int,
    total_supply_principal: int,
    total_borrow_principal: int,
    last_accrual: int,
    token_balance: int,
    tracking_supply_index: int,
    tracking_borrow_index: int,
    awaited_supply: int,
): void {
    var asset_dynamics: dict = pack_asset_dynamics(
        s_rate,
        b_rate,
        total_supply_principal,
        total_borrow_principal,
        last_accrual,
        token_balance,
        tracking_supply_index,
        tracking_borrow_index,
        awaited_supply,
    );

    self.evaaSet(
        256,
        asset_id,
        asset_dynamics!.beginParse(),
    );
}

fun `is_asset_dynamics_collection:has`(
    asset_dynamics_collection: dict,
    asset_id: int,
): int {
    var (_, f: int) = asset_dynamics_collection.evaaGet(256, asset_id);
    return f;
}
