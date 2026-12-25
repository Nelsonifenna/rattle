(module
  (import "rattle" "abort" (func (param i32)))
  (import "rattle" "trap" (func (param i32 i32)))
  (import "rattle" "remainder" (func (param f64 f64) (result f64)))
  (import "sys" "report" (func $report (param i64 i64) (result i64)))
  (import "sys" "write" (func $write (param i64 i64 i64) (result i64)))
  (memory (export "memory") 129 4096)
  (data (i32.const 65536) "ERRout")
  (func (export "_start") (result i32)
    i64.const 65536 i64.const 3 call $report i64.const 2 i64.ne if unreachable end
    i64.const 1 i64.const 65539 i64.const 3 call $write i64.const 2 i64.ne if unreachable end
    i32.const 23))
