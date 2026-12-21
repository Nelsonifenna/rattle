import "../data/basic-types"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"


fun parse_claim_asset_reserves_message(cs: slice): (slice, int, int) {
    var target_address: slice = cs.loadMsgAddress();
    var asset_id: int = cs.load_asset_id();
    var amount_to_claim: int = cs.load_amount();
    cs.assertEnd();
    return (target_address, asset_id, amount_to_claim);
}
