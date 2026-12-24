"""Translate the pinned SDK profile into Wasmtime operator costs."""
import hashlib
from pathlib import Path
import sys

profile = Path(sys.argv[1]).read_bytes()
if hashlib.sha256(profile).hexdigest() != "a695a1e5aa78576927f2c5e563202450c20e9eaee3611b6326ba3686fc49e9de":
    raise SystemExit("Unexpected AVM Wasmtime profile")
fields = dict(line.split("=", 1) for line in profile.decode().splitlines())
print("fn prices() -> wasmtime::OperatorCost {")
print("    let mut op = wasmtime::OperatorCost::new();")
for entry in fields["operator_cost"].removeprefix("op_prices_v1;").split(","):
    name, value = entry.split(":")
    print(f"    op.{name} = {int(value)};")
for entry in fields["variable_operator_costs"].split(","):
    name, value = entry.split(":")
    if name != "others":
        print(f"    op.variable.{name} = {int(value)};")
print("    op\n}")
print(f'pub const PAGE_PRICE: u64 = {int(fields["memory_page_price"])};')
