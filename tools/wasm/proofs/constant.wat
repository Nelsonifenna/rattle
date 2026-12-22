(module
  (func (export "x") (result i32)
    (local i32 i32 i32 i32 i32 i32 i32 i32 i32 i32 i64)
    i32.const 42
    local.set 0
    local.get 0
    return
    unreachable))
