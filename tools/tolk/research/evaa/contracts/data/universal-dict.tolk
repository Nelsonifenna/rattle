import "@stdlib/tvm-dicts"
import "../constants/errors"
// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../external/constants"


fun `upgrade_storage:get!`(storage: dict, field_name_hash: int): slice {
    var (value: slice, found: int) = storage.evaaGet(256, field_name_hash);
    assert (found != 0) throw ERROR_UNEXPECTED_EMPTY_VALUE;
    return value;
}
