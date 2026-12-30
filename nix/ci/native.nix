{ pkgs, root, tools ? { } }:
let
  lib = pkgs.lib;
  inventory = import ./native/inventory.nix { inherit root lib; };
  sourceSets = {
    antt = inventory.antt;
    antt-notices = inventory.anttNotices;
    antt-workflow = inventory.anttWorkflow;
    rattle-stage-readme = inventory.rattleStageReadme;
    rattle-project = inventory.rattleProject;
    rattle-compiler = inventory.rattleCompiler;
    x86-model = inventory.x86Model;
    wasm-rattle-support = inventory.wasmRattleSupport;
    wasm-first-programs = inventory.wasmFirstPrograms;
    bazel-impact = inventory.bazelImpact;
    tolk-compiler-tool = inventory.tolkCompilerTool;
    antt-action = inventory.anttAction;
    tolk-core = inventory.tolkCore;
    tolk-tvm-shared = inventory.tolkTvmShared;
    tolk-unit = inventory.tolkUnit;
    tolk-acceptance = inventory.tolkAcceptance;
    tolk-accounting = inventory.tolkAccounting;
    tolk-scripts = inventory.tolkScripts;
    tolk-unit-scripts = inventory.tolkUnitScripts;
    tolk-spec = inventory.spec.tolk;
    accounting-spec = inventory.spec.accounting;
    wasm = inventory.wasm;
    wasm-fixture = inventory.wasmFixture;
    wasm-candidate-tests = inventory.wasmCandidateTests;
    wasm-scripts = inventory.wasmScripts;
    wasm-integration-scripts = inventory.wasmIntegrationScripts;
    tvm = inventory.tvm;
    tvm-model = inventory.tvmModel;
    tvm-scripts = inventory.tvmScripts;
    tvm-spec = inventory.spec.tvm;
    release-inputs = inventory.releaseInputs;
    caller-inputs = inventory.callerInputs;
  };
  projection = id: names: { extra ? { } }:
    pkgs.writeText "rattle-${id}-source-projection.json" (builtins.toJSON {
      schema = "rattle.ci.source-projection.v1";
      obligation = id;
      sources = map (name: {
        inherit name;
        storePath = sourcePaths.${name};
      }) names;
      nativeExecutionRequired = true;
      inherit extra;
    });
  native = id: names: { suite ? null }:
    projection id names { extra = if suite == null then { } else { inherit suite; }; };
  wasmBase = [ "wasm" "wasm-candidate-tests" "wasm-scripts" "wasm-rattle-support" "antt" "antt-action" ];
  # Keep suite sources independent. The common candidate sources are shared
  # store objects, so a suite test edit does not duplicate or contaminate them.
  suiteSets = lib.mapAttrs' (id: fileset:
    lib.nameValuePair "${id}-tests" fileset
  ) inventory.suiteFiles;
  allSourceSets = sourceSets // suiteSets;
  materialized = lib.mapAttrs (_: fileset:
    toString (lib.fileset.toSource { inherit root fileset; })
  ) allSourceSets;
  # Stage validation and Bazel impact both consume the exact Rattle tree.
  # Share the same lazy value so Nix walks its files only once.
  sourcePaths = materialized // { wasm-rattle-tree-pin = materialized.rattle-project; };
  suiteExtras = {
    wasm-integration = [ "wasm-fixture" "wasm-rattle-tree-pin" "wasm-integration-scripts" ];
    wasm-finite = [ "wasm-first-programs" ];
    wasm-orders = [ "wasm-first-programs" ];
    wasm-execution = [ "wasm-fixture" ];
  };
  projectionWithTests = id: suite:
    pkgs.writeText "rattle-${id}-source-projection.json" (builtins.toJSON {
      schema = "rattle.ci.source-projection.v1";
      obligation = id;
      sources = map (name: {
        inherit name;
        storePath = sourcePaths.${name};
      }) (wasmBase ++ (suiteExtras.${id} or [ ]) ++ [ "${id}-tests" ]);
      nativeExecutionRequired = true;
      inherit suite;
    });
  nativeWithoutSuite = id: names: projection id names { };
in {
  # These outputs attest source identity only. The native job must still
  # execute its actual verifier and issue a separately scoped result receipt.
  bazel = nativeWithoutSuite "bazel" [ "rattle-project" "x86-model" "bazel-impact" "antt" ];
  installer = nativeWithoutSuite "installer" [ "release-inputs" ];
  callers = nativeWithoutSuite "callers" [ "caller-inputs" ];
  tvm = nativeWithoutSuite "tvm" [ "tvm" "tvm-model" "tvm-spec" "antt" "antt-action" "tolk-tvm-shared" "tvm-scripts" ];
  antt = nativeWithoutSuite "antt-kernels" [ "antt" "antt-workflow" ];
  unit = nativeWithoutSuite "tolk-unit" [ "tolk-core" "tolk-unit" "tolk-spec" "tolk-unit-scripts" ];
  acceptance = nativeWithoutSuite "tolk-acceptance" [ "tolk-core" "tolk-acceptance" "tolk-scripts" "tolk-compiler-tool" "rattle-compiler" "x86-model" "antt" "antt-notices" ];
  accounting = nativeWithoutSuite "tolk-accounting" [ "tolk-core" "tolk-accounting" "accounting-spec" "tolk-scripts" "tolk-compiler-tool" "rattle-compiler" "x86-model" "antt" "antt-notices" ];
  wasm-integration = projectionWithTests "wasm-integration" "integration";
  wasm-linked = projectionWithTests "wasm-linked" "linked";
  wasm-finite = projectionWithTests "wasm-finite" "finite";
  wasm-orders = projectionWithTests "wasm-orders" "orders";
  wasm-execution = projectionWithTests "wasm-execution" "execution";
  wasm-counter = projectionWithTests "wasm-counter" "counter";
}
