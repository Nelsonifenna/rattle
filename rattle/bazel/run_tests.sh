#!/bin/bash
# Copyright 2026 Anthropic PBC
# SPDX-License-Identifier: Apache-2.0

# run_tests.sh HARNESS IO_HARNESS LIST [SECONDS]: runs each test in a process of its own. A harness
# ending in `.wasm` runs under `$WASMTIME` (wasmtime when unset).
set -eu
harness=$(realpath -e "$1")
io_harness=$(realpath -e "$2")
[ -s "$3" ] || { echo "there are no tests"; exit 1; }

wasmtime=${WASMTIME:-wasmtime}
if [[ $harness == *.wasm || $io_harness == *.wasm ]]; then
  command -v "$wasmtime" > /dev/null || { echo "cannot find wasmtime at $wasmtime"; exit 1; }
fi

# A harness exits with 50 after a test returns, with 51 if its result is a failure, or with 52 if it lacks the test.
# A panic raises SIGILL (132), and running out of stack or memory raises SIGTRAP (133).
# A `.wasm` harness runs under wasmtime, where an `unreachable` trap maps to 132 and any other wasm
# trap, such as an out-of-bounds memory access or an exhausted call stack, maps to 133.
reason_for() {
  case $1 in
    50) echo "didn't panic" ;;
    51) echo "returned an error" ;;
    124) echo "timed out" ;;
    132) echo "panicked" ;;
    133) echo "ran out of room" ;;
    *) echo "status $1" ;;
  esac
}

# Each byte as a space and two digits, since a variable can't hold every byte.
hexadecimal() { od -An -v -tx1 | tr -d '\n'; }

# Whether the panic's message has this hexadecimal text. It follows the last "panicked: " or
# "panicked at LOCATION:" that starts a line, or else the first one.
has_message() {
  local all start message
  all=" 0a$(hexadecimal < "$errors")"
  start="$(printf panicked | hexadecimal)( 3a 20|$(printf ' at ' | hexadecimal)( 0[^a]| [^0].)* 3a 0a)"
  message=$(sed -nE "s/.* 0a$start//p; t; s/$start/:/; s/.*://p" <<< "${all% 0a}")
  [[ $message == *"$(sed 's/../ &/g' <<< "$1")"* ]]
}

errors=$(mktemp)
trap 'rm "$errors"' EXIT

passed=0 failed=0
while read -r id name expected text; do
  if [ "$expected" = ignored ]; then
    echo "ignored $name"
    continue
  fi

  for executable in "$harness" "$io_harness"; do
    # The outer redirection hides only the shell's own report of a signal.
    wasm=0
    case $executable in *.wasm) wasm=1 ;; esac
    status=0
    if [ $wasm = 1 ]; then
      { timeout "${4:-60}" "$wasmtime" run "$executable" "$id" < /dev/null 2> "$errors"; } 2> /dev/null || status=$?
      if [ $status = 134 ]; then
        if grep -qF 'wasm trap: wasm `unreachable` instruction executed' "$errors"; then
          status=132
        elif grep -qF 'wasm trap:' "$errors"; then
          status=133
        fi
      fi
    else
      { timeout "${4:-60}" "$executable" "$id" < /dev/null 2> "$errors"; } 2> /dev/null || status=$?
    fi
    cat "$errors" >&2
    [ $status = 52 ] || break
  done

  reason=
  case $expected:$status in
    :50) ;;
    panics:132) has_message "$text" || reason="panicked without the expected message" ;;
    *) reason=$(reason_for $status) ;;
  esac

  if [ -z "$reason" ]; then
    echo "ok      $name"
    passed=$((passed + 1))
  else
    echo "FAILED  $name: $reason"
    failed=$((failed + 1))
  fi
done < "$3"

echo "$passed passed, $failed failed"
[ $failed = 0 ]
