// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "constants"

@pure
fun cast_to_int<X>(x: X): int
    asm "NOP"

fun get_current_workchain(): int {
    var (wc, _) = currentAddressSlice().parseStdAddress();
    return (wc);
}

// https://github.com/ton-blockchain/token-contract/blob/main/misc/forward-fee-calc.fc#L6
const cant_have_this_many_cells = 1 << 64

fun cell_fwd_fee(wc: int, content: dict): int {
    assert ((wc == -1) | (wc == 0)) throw 107;
    var config_index: int = 25 + wc;
    var cfg: slice = blockchain.configParam(config_index)!!.beginParse().skipBits(8);
    var lump_price: int = cfg.loadUint(64);
    var bit_price: int = cfg.loadUint(64);
    var cell_price: int = cfg.loadUint(64);

    var (cells: int, bits: int, _) = content!.calculateSizeStrict(cant_have_this_many_cells);
    cells -= 1;
    bits -= content!.beginParse().remainingBitsCount();

    return lump_price + ((bits * bit_price + cells * cell_price + 65535) >> 16);
}

fun modest_fwd_fee_estimation(fwd_fee: int): int {
    return mulDivFloor(fwd_fee, 3, 2);
}
