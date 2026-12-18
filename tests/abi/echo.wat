(module
  (import "sys" "write" (func $write (param i64 i64 i64) (result i64)))
  (import "sys" "read" (func $read (param i64 i64 i64) (result i64)))
  (memory (export "memory") 3)
  (data (i32.const 131072) "\1b[>11u\1b[999;999H\1b[6n\1b[H")
  (func $say (param $at i64) (param $size i64)
    (drop (call $write (i64.const 1) (local.get $at) (local.get $size))))
  (func (export "_start") (result i32)
    (call $say (i64.const 131072) (i64.const 23))
    (block $done
      (loop $next
        (br_if $done (i64.le_s (call $read (i64.const 0) (i64.const 66000) (i64.const 1)) (i64.const 0)))
        (if (i32.eq (i32.load8_u (i32.const 66000)) (i32.const 27))
          (then
            (i32.store8 (i32.const 66000) (i32.const 94))
            (call $say (i64.const 66000) (i64.const 1))
            (br $next)))
        (call $say (i64.const 66000) (i64.const 1))
        (br_if $done (i32.eq (i32.load8_u (i32.const 66000)) (i32.const 68)))
        (br $next)))
    (i32.const 0)))
