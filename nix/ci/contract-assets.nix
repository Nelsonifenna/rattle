{ pkgs, root, tools, ... }:

let
  fs = pkgs.lib.fileset;
  near = root + "/tools/contracts/adapters/near";
  assets = fs.unions [
    (root + "/tools/contracts/src/adapters/near.LICENSE")
    (root + "/tools/contracts/acceptance/avm-split.sh")
    (root + "/tools/contracts/acceptance/meter_leaf.mjs")
    (root + "/tools/contracts/adapters/acki/stand/case.json")
    (near + "/fixtures.sh")
    (near + "/run.sh")
    (near + "/fixtures/Cargo.toml")
    (near + "/fixtures/Cargo.lock")
    (near + "/fixtures/flow/Cargo.toml")
    (near + "/fixtures/flow/src/lib.rs")
    (near + "/fixtures/ft/Cargo.toml")
    (near + "/fixtures/ft/src/lib.rs")
    (near + "/fixtures/global/Cargo.toml")
    (near + "/fixtures/global/src/lib.rs")
    (near + "/fixtures/near-codecs/Cargo.toml")
    (near + "/fixtures/near-codecs/src/lib.rs")
    (near + "/fixtures/yield/Cargo.toml")
    (near + "/fixtures/yield/src/lib.rs")
  ];
  src = fs.toSource { inherit root; fileset = assets; };
in {
  contracts-assets = pkgs.runCommand "rattle-contract-assets" {
    inherit src;
    nativeBuildInputs = [ pkgs.bash pkgs.coreutils pkgs.jq pkgs.nodejs_24 tools.rust199 ];
  } ''
    set -euo pipefail
    export HOME="$TMPDIR/home"
    export CARGO_HOME="$TMPDIR/cargo"
    export CARGO_NET_OFFLINE=true
    export PYTHONNOUSERSITE=1
    export LC_ALL=C
    export TZ=UTC
    mkdir -p "$HOME" "$CARGO_HOME" "$out"

    test -s "$src/tools/contracts/src/adapters/near.LICENSE"
    bash -n "$src/tools/contracts/acceptance/avm-split.sh"
    bash -n "$src/tools/contracts/adapters/near/fixtures.sh"
    bash -n "$src/tools/contracts/adapters/near/run.sh"
    node --check "$src/tools/contracts/acceptance/meter_leaf.mjs"
    jq -e 'type == "object" and (.accounts | type == "object") and (.external | type == "array")' \
      "$src/tools/contracts/adapters/acki/stand/case.json" >/dev/null

    cargo metadata --offline --locked --no-deps --format-version 1 \
      --manifest-path "$src/tools/contracts/adapters/near/fixtures/Cargo.toml" > "$out/near-fixtures.json"
    jq -e '
      ([.packages[].name] | sort) ==
        (["wc-near-flow", "wc-near-ft-sandbox", "wc-near-global", "wc-near-codecs-fixture", "wc-near-yield"] | sort) and
      (.packages | length == 5) and
      all(.packages[]; any(.targets[]; (.kind | index("cdylib")) != null))
    ' "$out/near-fixtures.json" >/dev/null
    echo '{"schema":"rattle.contract.assets.v1","status":"pass"}' > "$out/result.json"
  '';
}
