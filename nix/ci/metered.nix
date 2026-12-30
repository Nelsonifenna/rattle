{ pkgs, tools, sdk, rust, run, guestEnv, sdkLoader, acceptance, adapter }:

let
  # Different derivations and different work directories. A cold comparison
  # really builds twice, even if both requests share one Nix store.
  buildGuest = identity: run "rattle-metered-guest-${identity}" [
    (acceptance "metered-guest.sh")
    (adapter "metered")
  ] [ tools.rust199 ] ''
    ${guestEnv}
    build="$TMPDIR/guest-${identity}"
    bash "$src/tools/contracts/acceptance/metered-guest.sh" "$build"
    guest="$build/examples/metered"
    test -s "$guest/target/avm-build-provenance.txt"
    cp "$guest/target/avm/contract."{wasm,acab,descriptor} "$out/"
  '';
  first = buildGuest "first";
  second = buildGuest "second";
  guest = run "rattle-metered-reproducible" [ ] [ ] ''
    for file in contract.wasm contract.acab contract.descriptor; do
      cmp "${first}/$file" "${second}/$file"
      cp "${first}/$file" "$out/"
    done
  '';
  inspect = run "rattle-metered-inspect" [ ] [ ] ''
    "${rust.driver}/bin/rattle-contract" inspect --target acki-avm-v2 \
      --wasm "${guest}/contract.wasm" --acab "${guest}/contract.acab" \
      --descriptor "${guest}/contract.descriptor" > "$out/inspect.json"
  '';
  price = run "rattle-metered-price" [ ] [ ] ''
    "${rust.driver}/bin/rattle-contract" audit metered-price \
      --evidence "${guest}/contract.wasm" > "$out/price.json"
  '';
  vectors = map acceptance [ "meter.py" "meter_vectors.py" "routing.py" ];
  replay = version: host: run "rattle-metered-replay-${version}" (vectors ++ [
    (acceptance "avm-metered.sh")
    (acceptance "meter_stand.py")
    (adapter "metered")
  ]) [ ] ''
    export AVM_SDK_LOADER="${sdkLoader}"
    bash "$src/tools/contracts/acceptance/avm-metered.sh" --replay \
      "${version}" "${host}" "${guest}" "$src/tools/contracts/adapters/acki/metered" "$out/results"
  '';
  old = replay "0.7.4" sdk.sdk074;
  new = replay "0.7.7" sdk.sdk077;
  checker = vectors ++ [ (acceptance "meter_check.py") ];
  check = ''
    mkdir "$TMPDIR/settlement"
    cd "$TMPDIR/settlement"
    ln -s "${guest}"/contract.* "${inspect}/inspect.json" "${price}/price.json" .
    ln -s "${old}/results" 0.7.4
    ln -s "${new}/results" 0.7.7
    python3 -B "$src/tools/contracts/acceptance/meter_check.py" . > "$out/settlement.json"
  '';
  verified = run "rattle-metered-settlement" checker [ ] check;
in
(run "rattle-contract-metered" (checker ++ [
  (acceptance "avm-metered.sh")
  (acceptance "metered-guest.sh")
  (acceptance "meter_guest.mjs")
  "nix/ci/tests/metered.sh"
]) [ pkgs.shellcheck pkgs.nodejs_24 ] ''
  for script in avm-metered.sh metered-guest.sh; do
    bash -n "$src/tools/contracts/acceptance/$script"
    shellcheck -S warning "$src/tools/contracts/acceptance/$script"
  done
  bash "$src/nix/ci/tests/metered.sh" "$src/tools/contracts/acceptance/avm-metered.sh"
  ${check}
  cmp "${verified}/settlement.json" "$out/settlement.json"
  ln -s "$out/settlement.json" settlement.json
  node "$src/tools/contracts/acceptance/meter_guest.mjs" . > "$out/guest-check.json"
  cp "${guest}/contract.wasm" "$out/"
  jq -e '
    .scope == "isolated local stands" and .implementationEquivalence == "not-proved" and
    .sameDappSplit == "not-observed" and .completionOrders == 24 and .withdrawalOrders == 2 and
    (.hosts | keys == ["0.7.4", "0.7.7"]) and
    all(.hosts[]; .calls == 337 and .executions == 1201 and (.results | length) == 51)
  ' "$out/settlement.json" >/dev/null
'') // {
  ciCache = [ guest inspect price old new verified rust.driver ];
}
