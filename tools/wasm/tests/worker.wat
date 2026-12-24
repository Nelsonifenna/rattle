(module
    (import "env" "memory" (memory 1 1 shared))
    (import "sys" "write" (func $write (param i64 i64 i64) (result i64)))
    (export "memory" (memory 0))
    (func (export "rattle_thread") (param i32 i64 i32 i32)
        i32.const 16 local.get 0 i32.atomic.store
        i64.const 1 i64.const 16 i64.const 1 call $write drop))
