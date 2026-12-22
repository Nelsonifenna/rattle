// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "@stdlib/tvm-dicts"

const `TRUE` = -1
const `FALSE` = 0
const `MSG_INFO_REST_BITS` = 105
const `MSG_WITH_STATE_INIT_AND_BODY_SIZE` = 108
const `MSG_HAVE_STATE_INIT` = 4
const `MSG_STATE_INIT_IN_REF` = 2
const `MSG_BODY_IN_REF` = 1
const `MSG_ONLY_BODY_SIZE` = 107
const `sendmode::REGULAR` = 0
const `sendmode::PAY_FEES_SEPARATELY` = 1
const `sendmode::IGNORE_ERRORS` = 2
const `sendmode::DESTROY` = 32
const `sendmode::CARRY_ALL_REMAINING_MESSAGE_VALUE` = 64
const `sendmode::CARRY_ALL_BALANCE` = 128
const `sendmode::BOUNCE_ON_ACTION_FAIL` = 16
const `sendmode::ESTIMATE_FEE_ONLY` = 1024
const `reserve::REGULAR` = 0
const `reserve::AT_MOST` = 2
const `reserve::BOUNCE_ON_ACTION_FAIL` = 16

@pure
fun is_slice_data_equal(a: slice, b: slice): bool
    asm "SDEQ"

@pure
fun slice.loadMsgAddress(mutate self): slice
    asm( -> 1 0) "LDMSGADDR"

@pure
fun slice.parseStdAddress(self): (int, int)
    asm "REWRITESTDADDR"

@pure
fun currentAddressSlice(): slice
    asm "MYADDR"

@pure
fun dict.evaaGet(self, len: int, key: int): (slice, int)
    asm(key self len) "DICTUGET" "NULLSWAPIFNOT"

@pure
fun dict.evaaFirst(self, len: int): (int, slice, int)
    asm( -> 1 0 2) "DICTUMIN" "NULLSWAPIFNOT2"

@pure
fun dict.evaaNext(self, len: int, pivot: int): (int, slice, int)
    asm(pivot self len -> 1 0 2) "DICTUGETNEXT" "NULLSWAPIFNOT2"

@pure
fun dict.evaaSet(mutate self, len: int, key: int, value: slice): self
    asm(value key self len) "DICTUSET"

@pure
fun dict.evaaSetBuilder(mutate self, len: int, key: int, value: builder): self
    asm(value key self len) "DICTUSETB"

@pure
fun dict.is_udict_set_get(mutate self, len: int, key: int, value: slice): (slice, int)
    asm(value key self len) "DICTUSETGET" "NULLSWAPIFNOT"

fun powersOfTen(
    specific_tuple: [
        int,
        int,
        int,
        int,
        int,
        int,
        int,
        int,
        int,
        int,
        int,
        int,
        int,
    ],
): tuple
    asm "NOP"

fun fast_dec_pow(e: int): int {
    var t = powersOfTen(
        [
            1,
            10,
            100,
            1000,
            10000,
            100000,
            1000000,
            10000000,
            100000000,
            1000000000,
            10000000000,
            100000000000,
            1000000000000,
        ],
    );
    return t.get(e) as int;
}

fun get_prev_mc_blocks(): tuple
    asm "PREVMCBLOCKS"

fun storage_fees(): int
    asm "STORAGEFEES"

fun slice.load_bits_refs(mutate self, bits: int, refs: int): slice
    asm "SPLIT" "SWAP"

fun get_code(): dict
    asm "MYCODE"

fun slice.skip_coins(mutate self): void
    asm "LDGRAMS NIP"

@pure
fun dict.evaaEmpty(self): bool
    asm "DICTEMPTY"

@pure
fun builder.store_bool(self, x: int): builder
    asm(x self) "1 STI"

@pure
fun builder.store_query_id(self, q: int): builder
    asm(q self) "64 STU"

@pure
fun slice.load_query_id(mutate self): int
    asm( -> 1 0) "64 LDU"

fun int.scaled(self, b: int, c: int): int {
    return mulDivFloor(self, b, c);
}

fun dispatchUpgrade(balance: int, value: int, msg: dict, body: slice): void
    asm "0 CALLDICT"

const `reserve::INCREASE_BY_ORIGINAL_BALANCE` = 4
const `reserve::NEGATE_AMOUNT` = 8
const `reserve::ALL_BUT_AMOUNT` = 1
