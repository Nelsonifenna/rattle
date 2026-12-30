{ pkgs, root, tools }:

let
  fs = pkgs.lib.fileset;
  crateRoot = root + "/tools/contracts";
  rustPlatform = pkgs.makeRustPlatform {
    cargo = tools.rust199;
    rustc = tools.rust199;
  };

  sourceFiles = path: fs.fileFilter
    (file:
      file.hasExt "rs" ||
      file.hasExt "json" ||
      file.hasExt "wat" ||
      file.hasExt "sh" ||
      file.hasExt "tsv" ||
      file.hasExt "toml" ||
      file.hasExt "lock" ||
      file.hasExt "rt" ||
      file.hasExt "antt" ||
      file.hasExt "bazel" ||
      file.name == "profile")
    path;

  rustFileset = fs.unions [
      (crateRoot + "/Cargo.toml")
      (crateRoot + "/Cargo.lock")
      (sourceFiles (crateRoot + "/src"))
      # Some historical test vectors are deliberately included by the library
      # so production behavior and those audited vectors share exact bytes.
      (sourceFiles (crateRoot + "/tests/fixtures/avm"))
      (crateRoot + "/adapters/acki/metered")
      (crateRoot + "/adapters/acki/history.rs")
      (crateRoot + "/adapters/acki/build-history.sh")
      (crateRoot + "/adapters/acki/run.sh")
      (crateRoot + "/adapters/near/Cargo.lock")
      (sourceFiles (crateRoot + "/adapters/near/tests"))
      # project.rs uses include_bytes! over all SDK template variants.
      (crateRoot + "/templates")
      (crateRoot + "/model/.bazelversion")
      (crateRoot + "/model/.rattle-version")
      (crateRoot + "/model/src/main.rt")
      (crateRoot + "/model/specs/Lib.antt")
      (crateRoot + "/model/proofs/Lib.antt")
      (crateRoot + "/model/BUILD.bazel")
      (crateRoot + "/model/MODULE.bazel")
      (crateRoot + "/model/MODULE.bazel.lock")
  ];

  validationSource = fs.toSource {
    root = root;
    fileset = fs.unions [
      rustFileset
      (sourceFiles (crateRoot + "/tests"))
      (crateRoot + "/adapters/near/fixtures/Cargo.lock")
    ];
  };

  rustSource = fs.toSource {
    # Keep repository-relative paths in the source projection so the coverage
    # checker can match every declared file to its tracked repository path.
    root = root;
    fileset = rustFileset;
  };

  packageSource = fs.toSource {
    root = root;
    fileset = fs.unions [
      rustFileset
      (crateRoot + "/templates")
      (crateRoot + "/schemas")
      (crateRoot + "/adapters/acki/run.sh")
      (crateRoot + "/adapters/acki/build-history.sh")
      (crateRoot + "/adapters/acki/history.rs")
      (crateRoot + "/adapters/near/Cargo.toml")
      (crateRoot + "/adapters/near/Cargo.lock")
      (sourceFiles (crateRoot + "/adapters/near/tests"))
      (crateRoot + "/packaging/bundle.py")
      (crateRoot + "/packaging/smoke.sh")
    ];
  };

  packageFor = {
    name,
    src ? rustSource,
    doCheck ? false,
    checkPhase ? null,
    dontCargoBuild ? false,
    dontCargoInstall ? false,
    buildPhase ? null,
    installPhase ? null,
  }:
    rustPlatform.buildRustPackage ({
      pname = name;
      version = "0.0.0";
      inherit src;
      cargoRoot = "tools/contracts";
      cargoLock.lockFile = crateRoot + "/Cargo.lock";
      cargoBuildFlags = [ "--locked" ];
      cargoTestFlags = [ "--locked" ];
      cargoCheckFlags = [ "--locked" "--all-targets" "--" "-D" "warnings" ];
      inherit doCheck;
      cargoBuildType = "release";
      cargoCheckType = "release";
      cargoTestType = "release";
      buildAndTestSubdir = "tools/contracts";
      nativeBuildInputs = [ tools.rust199 ];
      dontUseCargoParallelTests = true;
      doInstallCheck = false;
      checkPhase = if checkPhase == null then "" else checkPhase;
      meta = {
        description = "Rattle contracts driver and oracle";
        license = pkgs.lib.licenses.asl20;
        platforms = [ "x86_64-linux" ];
      };
    }
      // pkgs.lib.optionalAttrs dontCargoBuild { dontCargoBuild = true; }
      // pkgs.lib.optionalAttrs dontCargoInstall { dontCargoInstall = true; }
      // pkgs.lib.optionalAttrs (buildPhase != null) { inherit buildPhase; }
      // pkgs.lib.optionalAttrs (installPhase != null) { inherit installPhase; });

  driver = packageFor {
    name = "rattle-contract";
  };

  validation = packageFor {
    name = "rattle-contract-validation";
    doCheck = true;
    checkPhase = ''
      runHook preCheck
      cd tools/contracts
      cargo fmt --all -- --check
      cargo test --locked --offline
      cargo clippy --locked --offline --all-targets -- -D warnings
      runHook postCheck
    '';
    src = validationSource;
    dontCargoBuild = true;
    dontCargoInstall = true;
    buildPhase = ":";
    installPhase = ''
      mkdir -p "$out"
    '';
  };

  packageCheck = pkgs.runCommand "contracts-package-smoke" {
    nativeBuildInputs = [
      pkgs.bash
      pkgs.coreutils
      pkgs.gnugrep
      pkgs.gnused
      pkgs.jq
      pkgs.python3Minimal
    ];
  } ''
    work="$TMPDIR/package-smoke"
    mkdir -p "$work"
    cp -R ${packageSource}/. "$work/source"
    chmod -R u+w "$work/source"
    mkdir -p "$work/source/tools/contracts/target/release"
    cp ${driver}/bin/rattle-contract "$work/source/tools/contracts/target/release/rattle-contract"
    cp ${driver}/bin/wc-oracle "$work/source/tools/contracts/target/release/wc-oracle"
    cd "$work/source/tools/contracts"
    WC_PROFILE=release WC_PREVIOUS_PROFILE=release bash packaging/smoke.sh
    mkdir -p "$out"
    driver_hash=$(sha256sum "$work/source/tools/contracts/target/release/rattle-contract" | cut -d' ' -f1)
    oracle_hash=$(sha256sum "$work/source/tools/contracts/target/release/wc-oracle" | cut -d' ' -f1)
    printf '{"schema":"rattle.ci.contracts-package.v1","status":"pass","driverSha256":"%s","oracleSha256":"%s"}\n' \
      "$driver_hash" "$oracle_hash" > "$out/result.json"
  '';
in {
  inherit driver rustSource;
  checks = {
    contracts-rust = validation;
    contracts-package = packageCheck // { ciCache = [ driver ]; };
  };
}
