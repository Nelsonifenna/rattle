// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
// cherry-picked from https://github.com/continuation-team/openlib.func/blob/main/openlib.func

@pure
fun `is_ext::addr_std`(addr: slice): int
    asm "b{10000000000} PUSHSLICE SDPPFXREV"

@pure
fun `is_ext::workchains_equal`(addr1: slice, addr2: slice): int
    asm "REWRITESTDADDR DROP SWAP REWRITESTDADDR DROP EQUAL"

@pure
fun `is_ext::workchain_match`(addr: slice, wc: int): int
    asm(wc addr) "REWRITESTDADDR DROP EQUAL"

@pure
fun `is_ext::addr_std_any_wc`(addr: slice): int
    asm "b{100} PUSHSLICE SDPPFXREV"

@pure
fun `is_ext::is_on_same_workchain`(addr: slice): int
    asm "REWRITESTDADDR DROP MYADDR REWRITESTDADDR DROP EQUAL"
