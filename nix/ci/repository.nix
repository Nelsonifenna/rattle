{ pkgs, root, tools, ... }:

let
  lib = pkgs.lib;
  fileset = lib.fileset;
  at = name: root + ("/" + name);
  source = entries: fileset.toSource {
    inherit root;
    fileset = fileset.unions entries;
  };
  paths = names: map at names;
  check = { name, src, nativeBuildInputs, command }:
    pkgs.runCommand name {
      inherit src nativeBuildInputs;
      dontUnpack = true;
      doCheck = false;
    } ''
      set -euo pipefail
      export HOME="$TMPDIR/home"
      export CARGO_HOME="$TMPDIR/cargo-home"
      export CARGO_TARGET_DIR="$TMPDIR/cargo-target"
      export PYTHONPYCACHEPREFIX="$TMPDIR/pycache"
      mkdir -p "$HOME" "$CARGO_HOME" "$CARGO_TARGET_DIR"
      cd "$src"
      ${command}
      mkdir -p "$out"
      printf '%s\n' '${name} passed' > "$out/result"
    '';

  workflowYamls = fileset.fileFilter
    (file: file.hasExt "yml" || file.hasExt "yaml")
    (at ".github/workflows");
  shellScriptInputs = fileset.unions [
    (fileset.fileFilter (file: file.hasExt "sh") (at ".github/scripts"))
    (fileset.fileFilter (file: file.hasExt "sh") (at ".github/runner"))
    (fileset.unions (paths [
      ".github/runner/build.yml"
      ".github/runner/accept-job"
    ]))
  ];
  workflowSources = source [
    workflowYamls
    shellScriptInputs
    (at "docs/install")
  ];
  scriptTests = map
    (name: at (".github/scripts/" + name))
    (lib.filter
      (name: lib.hasPrefix "test_" name && lib.hasSuffix ".py" name)
      (builtins.attrNames (builtins.readDir (at ".github/scripts"))));
  ciSources = source (scriptTests ++ paths [
    ".bazelignore"
    ".bazelversion"
    "BUILD.bazel"
    "MODULE.bazel"
    "MODULE.bazel.lock"
    "ci.bzl"
    "tools/ci"
    ".github/scripts/nix-cache.sh"
    ".github/scripts/tolk-compiler.sh"
    ".github/scripts/tolk-package.sh"
    ".github/scripts/nix_ci.py"
    ".github/scripts/nix_coverage.py"
    ".github/scripts/nix_metrics.py"
    ".github/scripts/promote.sh"
    ".github/scripts/release_evidence.py"
    ".github/scripts/seed.py"
    ".github/scripts/select_build.py"
    ".github/scripts/verify_build.py"
    ".github/scripts/version.py"
    ".github/scripts/watch_build.py"
    "nix/ci/inventory.json"
    "nix/ci/tests/graph.py"
    ".github/workflows/checks.yml"
    ".github/workflows/release.yml"
    ".github/runner/bridge.py"
    "docs/install"
    "tools/tolk/tests/compat/compiler.sh"
  ] ++ [ (pythonFiles ".github/scripts/preview") ]);
  pythonFiles = path: fileset.fileFilter
    (file: file.hasExt "py")
    (at path);
  helperSources = source [
    (pythonFiles "antt/bench/workload")
    (pythonFiles "antt/mathlib/tools")
    (fileset.difference (pythonFiles "antt/tools") (at "antt/tools/agda2antt"))
    (pythonFiles "antt/third_party/cctt/bench")
    (pythonFiles "antt/third_party/smalltt/bench")
  ];
  bootstrapSources = source (paths [
    "rattle/bootstrap.sh"
    "rattle/bootstrap/steps.sh"
    "rattle/bootstrap/check-steps.sh"
    "rattle/reference/stage0/stage0.sh"
    "rattle/bazel/rust.bzl"
    "rattle/reference/mounts/generate.sh"
    "rattle/reference/mounts/assembler_types/src/Lib.antt"
    "rattle/reference/mounts/syntax_types/src/Lib.antt"
    "rattle/reference/mounts/syntax/src/TheConstants.antt"
    "rattle/reference/mounts/limits/src/TheConstants.antt"
    "rattle/compiler/limits/src/lib.rt"
    "rattle/compiler/syntax/src/antt_text.rt"
    "rattle/compiler/syntax/src/parser/item_text.rt"
    "rattle/compiler/syntax/src/token.rt"
    "rattle/compiler/syntax/src/operator.rt"
    "rattle/compiler/backend/x86/assembler/src/instruction.rt"
    "rattle/third_party/rust-analyzer/compiler/syntax/src/operator.rt"
  ]);
  workspaceFiles = fileset.unions (map
    (path: fileset.fileFilter
      (file: file.hasExt "toml" || file.hasExt "lock" || file.hasExt "rs")
      (at path))
    [
      "antt"
      "rattle/bootstrap/image"
      "rattle/compiler/antt-facade"
      "tools/contracts/adapters/acki"
      "tools/contracts/templates"
    ]);
  cargoCheckFiles = path: fileset.fileFilter
    (file: !file.hasExt "md")
    (at path);
  anttCheckSources = source ((paths [
    "antt/Cargo.toml"
    "antt/Cargo.lock"
    "antt/third_party/agda/crates/antt-core/built-in/nat.core.antt"
    "antt/third_party/agda/crates/antt-elab/src/scope/blocks.rs"
    "antt/third_party/agda/crates/antt-native/modules/Nat.antt"
    "antt/third_party/cctt/crates/antt-terms/src/interval.rs"
    "antt/third_party/cubical/crates/antt-core/built-in/prim.core.antt"
    "antt/third_party/cubical/crates/antt-elab/prelude/Derive.antt"
    "antt/third_party/gcd/crates/antt-tactics/src/int.rs"
    "antt/third_party/lsp-server/crates/antt-lsp/src/framing.rs"
    "antt/third_party/pytudes/crates/antt-terms/src/sexp.rs"
    "antt/third_party/rust/crates/antt-elab/src/nearest.rs"
    "antt/third_party/sha2/crates/antt-appendvec/src/sha_ni.rs"
    "antt/third_party/unicode/invisible_table.rs"
    "antt/third_party/xz/crates/antt-bytes/src/hash.rs"
  ]) ++ [
    (cargoCheckFiles "antt/crates")
    (cargoCheckFiles "antt/kernels")
    (cargoCheckFiles "antt/tools/agda2antt")
  ]);
  workspaceMetadataInputs = source ((paths [
    ".github/workflows/cargo-workspaces.yml"
    ".github/scripts/cargo-workspaces.sh"
    ".github/scripts/avm-sdk.sh"
  ]) ++ [ workspaceFiles ]);
  metadataProjection = pkgs.runCommand "rattle-cargo-workspace-metadata-inputs" {
    src = workspaceMetadataInputs;
    nativeBuildInputs = [ pkgs.coreutils ];
    passthru = {
      source = workspaceMetadataInputs;
      sourceProjection = true;
      nativeExecutionRequired = true;
      obligation = "metadata";
    };
    meta.platforms = [ "x86_64-linux" ];
  } ''
    mkdir -p "$out/source"
    cp -R "$src"/. "$out/source/"
    printf '%s\n' '{"schema":"rattle.ci.source-projection.v1","obligation":"metadata","nativeExecutionRequired":true}' > "$out/manifest.json"
  '';
  rustTools = [ tools.rust199 pkgs.bash pkgs.coreutils pkgs.git ];
in {
  checks = {
  repo-config = check {
    name = "rattle-repo-config";
    src = source (paths [
      ".github/FUNDING.yml"
      ".github/ISSUE_TEMPLATE"
      ".github/dependabot.yml"
      ".github/runner/network.nft"
      ".github/runner/rattle-builder.service"
      ".github/runner/rattle-builder.timer"
      ".github/runner/rattle-vm@.service"
      ".github/runner/rattle-vm.socket"
      ".gitignore"
      "lighthouserc.js"
      "tools/wasm/tests/validate-report.mjs"
      "tools/contracts/.gitignore"
      "tools/contracts/model/.gitignore"
      "tools/tolk/.gitignore"
      "tools/tolk/.prettierrc"
      "tools/tolk/fixtures/.bazelversion"
      "tools/tolk/fixtures/guard"
      "tools/tolk/tests/guard.sh"
      "tools/tolk/research/evaa/.gitignore"
      "tools/tolk/research/evaa/reference"
      ".bazelversion"
      "nix/ci/config.py"
    ]);
    nativeBuildInputs = [ (pkgs.python3.withPackages (p: [ p.pyyaml ])) pkgs.git pkgs.nodejs_24 ];
    command = ''
      python3 -B nix/ci/config.py
      bash -n tools/tolk/tests/guard.sh
      bash -n tools/tolk/research/evaa/reference/check.sh
      node --check lighthouserc.js
      node --check tools/wasm/tests/validate-report.mjs
    '';
  };

  repo-lint = check {
    name = "rattle-repo-lint";
    src = workflowSources;
    nativeBuildInputs = [ pkgs.actionlint pkgs.shellcheck pkgs.bash pkgs.coreutils pkgs.jq ];
    command = ''
      actionlint .github/workflows/*.yml .github/runner/build.yml
      shellcheck -x -S warning .github/scripts/*.sh .github/runner/*.sh .github/runner/accept-job
      bash .github/scripts/test-pr-results.sh
    '';
  };

  repo-ci = check {
    name = "rattle-repo-ci-tests";
    src = ciSources;
    nativeBuildInputs = rustTools ++ [ pkgs.python3 pkgs.jq ];
    command = ''
      cargo fmt --manifest-path tools/ci/Cargo.toml --check
      cargo test --manifest-path tools/ci/Cargo.toml --locked --offline
      bash tools/tolk/tests/compat/compiler.sh
      python3 -B -m unittest discover .github/scripts
    '';
  };

  repo-helpers = check {
    name = "rattle-repo-python-helpers";
    src = helperSources;
    nativeBuildInputs = [ pkgs.python3 ];
    command = ''
      for dir in \
        antt/bench/workload \
        antt/mathlib/tools \
        antt/tools \
        antt/third_party/cctt/bench \
        antt/third_party/smalltt/bench; do
        if [ -d "$dir" ]; then
          python3 -m compileall -q -x '^antt/tools/agda2antt/' "$dir"
        fi
      done
    '';
  };

  repo-java = check {
    name = "rattle-repo-java-demo";
    src = source (paths [ "x86-model/x86-examples/java/Demo.java" ]);
    nativeBuildInputs = [ pkgs.jdk ];
    command = ''
      mkdir -p "$TMPDIR/classes"
      javac -proc:none -d "$TMPDIR/classes" x86-model/x86-examples/java/Demo.java
      test -n "$(find "$TMPDIR/classes" -type f -name '*.class' -print -quit)"
    '';
  };

  repo-bootstrap = check {
    name = "rattle-repo-bootstrap-isolation";
    src = bootstrapSources;
    nativeBuildInputs = [ pkgs.bash pkgs.coreutils pkgs.gawk pkgs.gnused pkgs.diffutils ];
    command = ''
      bash -n rattle/bootstrap.sh
      bash -n rattle/reference/stage0/stage0.sh
      bash rattle/bootstrap/check-steps.sh
      bash rattle/reference/mounts/generate.sh --check
    '';
  };

  repo-antt = pkgs.rustPlatform.buildRustPackage {
    pname = "rattle-antt-check";
    version = "0.1.0";
    src = anttCheckSources;
    cargoLock.lockFile = at "antt/Cargo.lock";
    cargo = tools.rust199;
    rustc = tools.rust199;
    cargoRoot = "antt";
    buildAndTestSubdir = "antt";
    doCheck = false;
    buildPhase = ''
      runHook preBuild
      cargo check --manifest-path antt/Cargo.toml --locked --package antt
      runHook postBuild
    '';
    installPhase = ''
      runHook preInstall
      mkdir -p "$out"
      printf '%s\n' 'cargo check --package antt passed' > "$out/result"
      runHook postInstall
    '';
  };
  };
  native = {
    metadata = metadataProjection;
    graph = pkgs.writeText "rattle-graph-regression-inputs" (toString (source [
      (at "flake.nix")
      (at "flake.lock")
      (at "nix/ci/inventory.json")
      (at "nix/ci/tests/graph.py")
      (at "nix/ci/tests/test_signed_transfer.py")
      (at ".github/scripts/nix-transfer.sh")
      (at ".github/scripts/nix_coverage.py")
      (fileset.fileFilter (file: file.hasExt "nix") (at "nix/ci"))
    ]));
  };
}
