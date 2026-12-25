(component
  (import "wasi:cli/environment@0.3.0" (instance $env
    (export "get-arguments" (func (result (list string))))))
  (alias export $env "get-arguments" (func $get-arguments))
  ;; Insert the guest here
  (core module $host
    (func (export "abort") (param i32) unreachable)
    (func (export "trap") (param i32 i32) unreachable)
    (func (export "remainder") (param f64 f64) (result f64) unreachable))
  (core instance $host (instantiate $host))
  (core instance $guest (instantiate 0 (with "rattle" (instance $host))))

  ;; The host gets 1 MiB for one argument list. Only the count reaches Rattle.
  (core module $args
    (memory (export "memory") 16 16)
    (global $next (mut i32) (i32.const 8))
    (func (export "realloc") (param $ptr i32) (param $old i32)
          (param $align i32) (param $size i32) (result i32)
      (local $start i32)
      (if (i32.or (local.get $ptr) (local.get $old)) (then unreachable))
      (local.set $start (i32.and
        (i32.add (global.get $next) (i32.sub (local.get $align) (i32.const 1)))
        (i32.sub (i32.const 0) (local.get $align))))
      (if (i32.gt_u (local.get $start) (i32.const 1048576)) (then unreachable))
      (if (i32.gt_u (local.get $size) (i32.sub (i32.const 1048576) (local.get $start)))
        (then unreachable))
      (global.set $next (i32.add (local.get $start) (local.get $size)))
      (local.get $start)))
  (core instance $args (instantiate $args))
  (alias core export $args "memory" (core memory $memory))
  (alias core export $args "realloc" (core func $alloc))
  (core func $argv (canon lower (func $get-arguments) (memory $memory) (realloc $alloc)))
  (type $result (result))
  (type $command (func async (result $result)))
  (core func $done (canon task.return (result $result)))
  (core instance $abi
    (export "memory" (memory $memory))
    (export "argv" (func $argv))
    (export "finish" (func $done)))
  (core module $wrapper
    (import "abi" "memory" (memory 16 16))
    (import "abi" "argv" (func $argv (param i32)))
    (import "abi" "finish" (func $finish (param i32)))
    (import "guest" "unpaired" (func $unpaired (param i32) (result i32)))
    (func (export "run") (result i32)
      (local $argc i32)
      (call $argv (i32.const 0))
      (local.set $argc (i32.load (i32.const 4)))
      ;; Wasmtime passes the command name first.
      (call $finish (call $unpaired (if (result i32) (local.get $argc)
        (then (i32.sub (local.get $argc) (i32.const 1)))
        (else (i32.const 0)))))
      (i32.const 0))
    ;; The command finishes without suspending.
    (func (export "callback") (param i32 i32 i32) (result i32) unreachable))
  (core instance $cli (instantiate $wrapper
    (with "abi" (instance $abi))
    (with "guest" (instance $guest))))
  (alias core export $cli "callback" (core func $callback))
  (func $run (type $command) (canon lift (core func $cli "run") async (callback $callback)))
  (instance $app (export "run" (func $run)))
  (export "wasi:cli/run@0.3.0" (instance $app)))
