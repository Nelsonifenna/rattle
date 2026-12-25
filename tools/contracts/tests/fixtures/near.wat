(module
  (import "env" "input" (func (param i64)))
  (import "env" "sha3_256" (func (param i64 i64 i64)))
  (memory (export "memory") 1 4)
  (global (export "__heap_base") i32 (i32.const 16))
  (func (export "__helper"))
  (func (export "alloc") (param i32) (result i32) local.get 0)
  (func (export "reserve"))
  ;; A static inspection must never instantiate the module
  (func $trap unreachable)
  (start $trap))
