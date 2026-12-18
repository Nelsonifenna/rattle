(module
  (import "rattle" "abort" (func $abort (param i32)))
  (import "sys" "report" (func $report (param i64 i64) (result i64)))
  (memory (export "memory") 3)
  (data (i32.const 131072) "panicked at a hand-made module\n")
  (func (export "_start") (result i32)
    (drop (call $report (i64.const 131072) (i64.const 31)))
    (call $abort (i32.const 0))
    (unreachable)))
