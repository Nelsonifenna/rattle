{ pkgs, root, rust, tools, ... }:

let
  lib = pkgs.lib;
  fs = lib.fileset;
  sdk = import ./sdk.nix { inherit pkgs; };
  # Match the checked host reference without changing the signed SDK files.
  sdkLoader = pkgs.writeShellScript "avm-sdk-loader" ''
    exec ${pkgs.stdenv.cc.bintools.dynamicLinker} \
      --library-path ${lib.makeLibraryPath [ pkgs.stdenv.cc.cc.lib pkgs.glibc ]} "$@"
  '';
  # The guest builder re-executes itself as the WASM linker. Loading it via
  # ld.so directly would make /proc/self/exe point to ld.so. Patch a separate
  # runtime copy, keeping the SHA256SUMS-verified distribution intact.
  guestBuilder = pkgs.runCommand "avm-contract-build-0.7.7" {
    nativeBuildInputs = [ pkgs.patchelf ];
  } ''
    mkdir -p "$out/bin"
    cp "${sdk.sdk077}/bin/avm-contract-build" "$out/bin/avm-contract-build"
    chmod u+w "$out/bin/avm-contract-build"
    patchelf --set-interpreter "${pkgs.stdenv.cc.bintools.dynamicLinker}" \
      --set-rpath "${lib.makeLibraryPath [ pkgs.stdenv.cc.cc.lib pkgs.glibc ]}" "$out/bin/avm-contract-build"
  '';
  python = pkgs.python312.withPackages (ps: [
    (ps.buildPythonPackage {
      pname = "blake3";
      version = "1.0.8";
      format = "wheel";
      src = pkgs.fetchurl {
        url = "https://files.pythonhosted.org/packages/5b/94/eafaa5cdddadc0c9c603a6a6d8339433475e1a9f60c8bb9c2eed2d8736b6/blake3-1.0.8-cp312-cp312-manylinux_2_17_x86_64.manylinux2014_x86_64.whl";
        sha256 = "504d1399b7fb91dfe5c25722d2807990493185faa1917456455480c36867adb5";
      };
      dependencies = [ ps.typing-extensions ];
      pythonImportsCheck = [ "blake3" ];
    })
  ]);
  source = paths:
    fs.toSource {
      inherit root;
      fileset = fs.unions (map (path: root + "/${path}") paths);
    };
  shellTools = [
    pkgs.bash
    pkgs.coreutils
    pkgs.findutils
    pkgs.gawk
    pkgs.gnugrep
    pkgs.gnused
    pkgs.gnutar
    pkgs.gzip
    pkgs.jq
    python
  ];
  run = name: paths: packages: command:
    pkgs.runCommand name {
      src = if paths == [ ] then null else source paths;
      nativeBuildInputs = shellTools ++ packages;
    } ''
      set -euo pipefail
      export HOME="$TMPDIR/home"
      export XDG_CACHE_HOME="$TMPDIR/cache"
      export PYTHONPYCACHEPREFIX="$TMPDIR/pycache"
      export PYTHONNOUSERSITE=1
      export PYTHONHASHSEED=0
      export LC_ALL=C
      export TZ=UTC
      export CARGO_NET_OFFLINE=true
      export RUSTUP_TOOLCHAIN=1.99.1
      mkdir -p "$HOME" "$out"
      ${command}
    '';

  matrix = builtins.fromJSON (builtins.readFile (root + "/tools/contracts/acceptance/matrix.json"));
  refPath = ref: builtins.head (lib.splitString "#" ref);
  evidenceFiles = lib.unique ([ (refPath matrix.spec) ] ++
    (lib.concatMap (row: map refPath (row.evidence or [])) matrix.rows));
  evidencePaths = [
    "tools/contracts/acceptance/audit.py"
    "tools/contracts/acceptance/matrix.json"
  ] ++ evidenceFiles;
  evidenceFilesJson = builtins.toJSON evidenceFiles;

  acceptance = path: "tools/contracts/acceptance/${path}";
  inspectionModules = [ "inspect_balances" "inspect_retention" ];
  inspectionTests = builtins.filter (path: builtins.pathExists (root + "/${path}"))
    (map (name: acceptance "${name}_test.py") inspectionModules);
  adapter = path: "tools/contracts/adapters/acki/${path}";
  hostStand = import ./host.nix { inherit pkgs root tools sdk; };

  guestEnv = ''
    export AVM_SDK_LOADER="${sdkLoader}"
    export AVM_GUEST_BUILDER="${guestBuilder}/bin/avm-contract-build"
    export AVM_GUEST_CARGO="${tools.rust199}/bin/cargo"
    export AVM_GUEST_RUSTC="${tools.rust199}/bin/rustc"
    export SDK_SOURCE="${sdk.sdk077}"
  '';
in {
  contracts-evidence = run "rattle-contract-evidence" evidencePaths [ ] ''
    export RATTLE_TRACKED_FILES=${lib.escapeShellArg evidenceFilesJson}
    python3 -B "$src/tools/contracts/acceptance/audit.py"
    jq -e '
      [.rows[] | select(.gate_status != "verified") | .id] as $pending |
      select($pending | index("A06")) |
      {schema: "rattle.contract.evidence.v1", status: "pass", gates: (.rows | length),
       open: $pending, paths: ([.rows[].evidence[]? | split("#")[0]] | unique | length)}
    ' "$src/tools/contracts/acceptance/matrix.json" > "$out/result.json"
  '';

  contracts-inspection = run "rattle-contract-inspection" ([
    (acceptance "inspect_avm.sh")
    "tools/contracts/schemas/avm-history.json"
  ] ++ (map (name: acceptance "${name}.py") inspectionModules) ++ inspectionTests) [ pkgs.shellcheck ] ''
    bash -n "$src/tools/contracts/acceptance/inspect_avm.sh"
    shellcheck -S warning "$src/tools/contracts/acceptance/inspect_avm.sh"
    cd "$src/tools/contracts/acceptance"
    python3 -B -m py_compile ${lib.escapeShellArgs (map (name: "${name}.py") inspectionModules)}
    ${lib.optionalString (inspectionTests != [ ]) ''
      python3 -B -m unittest -v ${lib.escapeShellArgs (map builtins.baseNameOf inspectionTests)}
    ''}
    jq -e 'type == "object"' "$src/tools/contracts/schemas/avm-history.json" >/dev/null
    echo '{"schema":"rattle.contract.inspection.v1","status":"pass"}' > "$out/result.json"
  '';

  contracts-schedules = run "rattle-contract-schedules" [
    (acceptance "schedules.py")
    (acceptance "schedule-fixture.json")
    (acceptance "interruption.py")
  ] [ ] ''
    cd "$src/tools/contracts/acceptance"
    python3 -B schedules.py > "$out/schedules.json"
    python3 -B interruption.py > "$out/interruption.json"
    status=0
    python3 -B schedules.py --max-schedules 2 > "$out/partial.json" || status=$?
    test "$status" = 5
    jq -e '(.explored | length) == 2 and (.omitted | length) == 13' "$out/partial.json" >/dev/null
  '';

  contracts-probes = run "rattle-contract-probes" [
    (acceptance "avm_probe_test.py")
    (acceptance "shellnet_opening_test.py")
    (acceptance "avm_probe.py")
    (acceptance "partition_candidates.py")
    (acceptance "shellnet_probe.py")
    (acceptance "probe_stand.py")
    (acceptance "routing.py")
  ] [ ] ''
    cd "$src/tools/contracts/acceptance"
    python3 -B -m unittest -v avm_probe_test shellnet_opening_test
    echo '{"schema":"rattle.contract.probes.v1","status":"pass"}' > "$out/result.json"
  '';

  contracts-metered = import ./metered.nix {
    inherit pkgs tools sdk rust run guestEnv sdkLoader acceptance adapter;
  };

} // import ./avm.nix {
  inherit pkgs tools sdk rust run guestEnv acceptance adapter hostStand;
}
