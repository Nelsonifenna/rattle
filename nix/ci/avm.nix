{ pkgs, tools, sdk, rust, run, guestEnv, acceptance, adapter, hostStand }:

let
  common = map acceptance [ "avm-start.bash" "avm-remote.bash" ];
  peers = common ++ map acceptance [ "avm-peers.bash" "routing.py" ];
  probes = map acceptance [ "avm_probe.py" "probe_stand.py" "routing.py" ];
  pythonPath = ''
    export PYTHONPATH="$src/tools/contracts/acceptance"
  '';
  routing = run "rattle-avm-routing" (peers ++ [
    (acceptance "avm-routing.sh")
    (adapter "routing")
  ]) [ tools.rust199 ] ''
    ${guestEnv}
    export AVM_STABLE_WORKDIR=yes
    bash "$src/tools/contracts/acceptance/avm-routing.sh" "$out/run"
    test -s "$out/run/settlement.json"
  '';
  router = run "rattle-avm-router" [
    (acceptance "avm-open.sh")
    (acceptance "routing.py")
    (adapter "stand/capture.py")
    (adapter "stand/check.py")
    (adapter "stand/profile.py")
    (adapter "stand/Cargo.toml")
    (adapter "stand/src")
  ] [ ] ''
    ${pythonPath}
    export SDK_SOURCE="${sdk.sdk077}"
    export AVM_HOST_STAND="${hostStand}/bin/rattle-avm-stand"
    export AVM_OPEN_TARGET_DIR="$TMPDIR/avm-open"
    bash "$src/tools/contracts/acceptance/avm-open.sh" "$out/run" --reference "${routing}/run"
  '';
  probe = plan: options: expected:
    run "rattle-${plan}" (peers ++ probes ++ [
      (acceptance "avm-probe.sh")
      (acceptance "probe_compare.py")
      (acceptance "partition_candidates.py")
      (acceptance "${plan}.json")
      (adapter "probe")
      (adapter "stand/check.py")
    ]) [ tools.rust199 ] ''
      ${guestEnv}
      export AVM_STABLE_WORKDIR=yes
      ${pythonPath}
      work="$TMPDIR/${plan}"
      plan="$PYTHONPATH/${plan}.json"
      bash "$PYTHONPATH/avm-probe.sh" "$work" ${options}
      python3 -B "$PYTHONPATH/avm_probe.py" --plan "$plan" --wasm "$work/contract.wasm" > "$out/payments.json"
      echo "${expected}  $out/payments.json" | sha256sum --check
      python3 -B "$PYTHONPATH/probe_compare.py" --sdk-run "$work" \
        --stand "${hostStand}/bin/rattle-avm-stand" --plan "$plan"
      cp "$work/settlement.json" "$out/"
    '';
  opening = probe "shellnet-probe" ""
    "8faa94ba9f435049b6fa5f55c1335b5878a66e3aeaf63aec72e3b9fc338ad3d4";
  boundaries = probe "shellnet-boundaries" "--boundaries"
    "3c592028c8550f94ecee5e69eb5894932bd6afdee33e328d99782212b9a694fc";
in {
  contracts-router-host = hostStand;

  contracts-deliveries = (run "rattle-contract-deliveries" [
    (acceptance "avm_settlement.py")
  ] [ ] ''
    export WC_DRIVER="${rust.driver}/bin/rattle-contract"
    # The negative controls mutate copies. Store paths remain immutable.
    cp -R "${routing}/run" "$TMPDIR/deliveries"
    cp -R "${router}/run" "$TMPDIR/router"
    chmod -R u+w "$TMPDIR/deliveries" "$TMPDIR/router"
    python3 -B "$src/tools/contracts/acceptance/avm_settlement.py" \
      --sdk-run "$TMPDIR/deliveries" --router-run "$TMPDIR/router" --out "$TMPDIR/settlement"
    cp "$TMPDIR/settlement/report.json" "$out/"
  '') // { ciCache = [ routing router rust.driver ]; };

  contracts-shellnet = (run "rattle-contract-shellnet" [ ] [ ] ''
    cp "${opening}/payments.json" "$out/probe.json"
    cp "${boundaries}/payments.json" "$out/boundaries.json"
  '') // { ciCache = [ opening boundaries ]; };

  contracts-limits = run "rattle-contract-limits" (common ++ probes ++ [
    (acceptance "avm-limits.sh")
    (acceptance "probe_limits.py")
    (adapter "limits")
  ]) [ tools.rust199 ] ''
    ${guestEnv}
    export AVM_STABLE_WORKDIR=yes
    ${pythonPath}
    bash "$PYTHONPATH/avm-limits.sh" "$TMPDIR/limits"
    jq -e 'length == 6' "$TMPDIR/limits/limits.json" >/dev/null
    cp "$TMPDIR/limits/limits.json" "$out/"
  '';
}
