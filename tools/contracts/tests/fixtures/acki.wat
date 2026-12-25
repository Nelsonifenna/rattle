(module
  (import "avm" "precompile" (func (param i32 i32 i32 i32) (result i32)))
  (memory (export "memory") 1)
  (func (export "avm_guest_alloc") (param i32) (result i32) i32.const 0)
  (func (export "avm_guest_free") (param i32 i32))
  (func (export "init") (param i32 i32) (result i64) i64.const 0)
  (func (export "process_message") (param i32 i32) (result i64) i64.const 0)
  (func (param i64 i64) (result i64 i64)
    local.get 0 local.get 1 i64.mul_wide_u))
