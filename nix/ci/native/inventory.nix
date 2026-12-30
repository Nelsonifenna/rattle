{ root, lib }:
let
  p = path: root + ("/" + path);
  checked = path:
    if builtins.pathExists (p path) then p path
    else throw "native CI projection refers to missing input ${path}";
  tree = path: lib.fileset.fromSource (checked path);
  optionalTree = path:
    if builtins.pathExists (p path) then tree path else lib.fileset.unions [ ];
  paths = values: lib.fileset.unions (map tree values);
  projectLicenseFiles = path:
    lib.fileset.fileFilter
      (file:
        lib.hasPrefix "LICENSE" file.name ||
        lib.hasPrefix "UNLICENSE" file.name ||
        lib.hasPrefix "NOTICE" file.name ||
        lib.hasPrefix "COPYING" file.name ||
        lib.hasPrefix "COPYRIGHT" file.name ||
        lib.hasPrefix "AUTHORS" file.name)
      (checked path);
  withoutReadmes = path:
    let source = checked path;
    in lib.fileset.intersection
      (lib.fileset.fromSource source)
      (lib.fileset.fileFilter (file: file.name != "README.md") source);
  wasmSupportFile = file:
    file.hasExt "antt" ||
    builtins.elem file.name [ "antt-project.json" "contracts.json" "credit.mir.txt" "LICENSE" "NOTICE" ] ||
    lib.hasPrefix "LICENSE" file.name ||
    lib.hasPrefix "COPYRIGHT" file.name;
  wasmSupportTree = path:
    lib.fileset.fileFilter wasmSupportFile (checked path);
  antt = lib.fileset.unions [
    (lib.fileset.difference (tree "antt") (paths [
      "antt/docs"
      "antt/README.md"
      "antt/NOTICE.md"
    ]))
    # The AnTT cache manifest includes all tracked root Cargo settings. The
    # directory is absent today, but its future addition must change identity.
    (optionalTree ".cargo")
  ];
  anttNotices = paths [ "antt/NOTICE.md" ];
  rattleTree = tree "rattle";
  x86Model = tree "x86-model";
  # This is shared with the WASM tree-pin input. The impact runner also needs
  # x86Model, but it is a separate, explicit source rather than widening every
  # consumer of Rattle itself.
  rattleProject = rattleTree;
  rattleCompiler = lib.fileset.unions [
    # Bootstrap reads the compiler and model closure, not the native test
    # suite. Bazel still loads this Starlark macro from compiler BUILD files.
    (lib.fileset.difference (tree "rattle") (paths [
      "rattle/docs"
      "rattle/README.md"
      "rattle/RELATED_WORK.md"
      "rattle/tests"
      "rattle/examples"
      "rattle/bootstrap/README.md"
      "rattle/bootstrap/BACKEND.md"
      "rattle/reference/README.md"
      "rattle/reference/RULES.md"
    ]))
    (tree "rattle/tests/defs.bzl")
    # Only excluded directories can contain notices absent from the source above.
    (projectLicenseFiles "rattle/docs")
    (projectLicenseFiles "rattle/tests")
    (projectLicenseFiles "rattle/examples")
    (paths [ "rattle/bootstrap/notices.md" ])
  ];
  wasmRattleSupport = lib.fileset.unions [
    (wasmSupportTree "rattle/logic/semantics")
    (wasmSupportTree "rattle/third_party/lean4")
    (wasmSupportTree "rattle/third_party/minirust")
    (wasmSupportTree "rattle/third_party/rust")
  ];
  wasmFirstPrograms = paths [
    "rattle/tests/first_programs/bowling_night/src/main.rt"
    "rattle/tests/first_programs/bowling_night/expected.txt"
    "rattle/tests/first_programs/dungeon_crawl/src/main.rt"
    "rattle/tests/first_programs/dungeon_crawl/expected.txt"
    "rattle/tests/first_programs/grocery_receipt/src/main.rt"
    "rattle/tests/first_programs/grocery_receipt/expected.txt"
    "rattle/tests/first_programs/matrix_product/src/main.rt"
    "rattle/tests/first_programs/matrix_product/expected.txt"
    "rattle/tests/first_programs/meter_ring_buffer/src/main.rt"
    "rattle/tests/first_programs/meter_ring_buffer/expected.txt"
    "rattle/tests/first_programs/weekly_timesheet/src/main.rt"
    "rattle/tests/first_programs/weekly_timesheet/expected.txt"
  ];
  bazelImpact = lib.fileset.unions [
    tolkCompilerTool
    (tree ".github/scripts/runner.sh")
  ];
  tolkCompilerTool = lib.fileset.unions [
    (paths [
      "tools/ci/Cargo.toml"
      "tools/ci/Cargo.lock"
      "tools/ci/src/native.rs"
      "tools/ci/src/common.rs"
      "tools/ci/src/impact.rs"
      "tools/ci/src/native_inputs.rs"
      "docs/install"
    ])
    (optionalTree ".cargo")
  ];
  tolkCore = paths [
    "tools/tolk/src"
    "tools/tolk/schemas"
    "tools/tolk/fixtures/MODULE.bazel"
    "tools/tolk/fixtures/baseline.json"
    "tools/tolk/package.json"
    "tools/tolk/package-lock.json"
    "tools/tolk/tsconfig.json"
  ];
  tolkTvmShared = paths [
    "tools/tolk/package.json"
    "tools/tolk/package-lock.json"
    "tools/tolk/src/json.ts"
    "tools/tolk/src/acton.ts"
    "tools/tolk/src/trace.ts"
  ];
  tolkUnit = lib.fileset.unions [
    (lib.fileset.fileFilter
      (file:
        file.hasExt "ts" ||
        file.hasExt "tolk" ||
        file.hasExt "json" ||
        file.hasExt "rt" ||
        file.hasExt "antt" ||
        file.hasExt "toml")
      (checked "tools/tolk/tests"))
    (paths [
      "tools/tolk/tests/check.sh"
      "tools/tolk/tests/compat/accounting.sh"
      "tools/tolk/tests/inspect.cjs"
      "tools/tolk/fixtures/consecutive.tolk"
      "tools/tolk/fixtures/counter.schema.json"
      "tools/tolk/fixtures/wire.json"
    ])
    (paths [ "tools/tolk/examples" ])
    (withoutReadmes "tools/tolk/research/moon")
  ];
  tolkPackageInputs = paths [
    "tools/tolk/examples"
    "tools/tolk/schemas"
    "tools/tolk/package.sh"
    "tools/tolk/README.md"
    "tools/tolk/ACCEPTANCE.md"
    "tools/tolk/UPSTREAM.md"
    "LICENSE"
    "NOTICE"
  ];
  tolkEvaaTemplate = lib.fileset.unions [
    (paths [
      "tools/tolk/research/evaa/Acton.toml"
      "tools/tolk/research/evaa/LICENSE.md"
      "tools/tolk/research/evaa/README.md"
      "tools/tolk/research/evaa/rattle-tolk.json"
      "tools/tolk/research/evaa/contracts"
      "tools/tolk/research/evaa/tests"
      "tools/tolk/research/evaa/verification"
    ])
  ];
  tolkAcceptance = lib.fileset.unions [
    (paths [
      "tools/tolk/tests/acceptance.ts"
      "tools/tolk/tests/snapshot.test.ts"
      "tools/tolk/tests/limits/oracle.ts"
      "tools/tolk/fixtures/consecutive.tolk"
      "tools/tolk/fixtures/wire.json"
      "tools/tolk/tests/compat/toggle"
      "tools/tolk/tests/compat/snapshot-driver.ts"
      "tools/tolk/tests/compat/followup.ts"
      "tools/tolk/tests/compat/evidence.ts"
      "tools/tolk/tests/compat/replay.ts"
      "tools/tolk/tests/compat/report.ts"
      "tools/tolk/tests/compat/regenerate.ts"
      "tools/tolk/tests/compat/failures.ts"
      "tools/tolk/tests/compat/coverage.ts"
      "tools/tolk/tests/compat/instances.ts"
      "tools/tolk/tests/compat/json.ts"
      "tools/tolk/tests/compat/legacy.sh"
      "tools/tolk/tests/compat/installer.sh"
      "tools/tolk/tests/mutations/proof.sh"
    ])
    tolkEvaaTemplate
    tolkPackageInputs
  ];
  tolkAccounting = lib.fileset.unions [
    (paths [
      "tools/tolk/package.sh"
      "tools/tolk/tests/compat/settlement.ts"
      "tools/tolk/tests/compat/settlement-proof.ts"
      "tools/tolk/tests/compat/register-cases.ts"
      "tools/tolk/tests/compat/register-replay.ts"
      "tools/tolk/tests/compat/replay.ts"
      "tools/tolk/tests/compat/json.ts"
      "tools/tolk/tests/compat/failures.ts"
      # settlement.ts copies these projects and their subject tests. It
      # reads only the installed example's compiler pin.
      "tools/tolk/research/accounting/pair"
      "tools/tolk/research/accounting/pair.subject.tolk.in"
      "tools/tolk/research/accounting/register"
      "tools/tolk/research/accounting/register.subject.tolk.in"
      "tools/tolk/examples/pair/verification/toolchain.lock.json"
    ])
  ];
  tolkScripts = paths [
    ".github/scripts/runner.sh"
    ".github/scripts/tolk-tools.sh"
    ".github/scripts/tolk-compiler.sh"
    ".github/scripts/tolk-package.sh"
    ".github/scripts/verify_build.py"
    ".github/workflows/tolk.yml"
  ];
  tolkUnitScripts = paths [
    ".github/scripts/runner.sh"
    ".github/scripts/tolk-tools.sh"
    ".github/workflows/tolk.yml"
  ];
  wasm = lib.fileset.unions [
    (lib.fileset.difference
      (lib.fileset.intersection
        (lib.fileset.fromSource (checked "tools/wasm"))
        (lib.fileset.fileFilter (file: file.name != "README.md") (checked "tools/wasm")))
      (paths [ "tools/wasm/tests" ]))
    # package.sh copies these example sources into every common archive.
    (paths [
      "tools/wasm/tests/counter/main.rt"
      "tools/wasm/tests/counter/expected.txt"
      "tools/wasm/tests/echo/main.rt"
      "tools/wasm/tests/echo/ffi.json"
      "tools/wasm/tests/echo/ffi.mjs"
    ])
  ];
  wasmFixture = paths [
    "spec/wasm/pilot.tsv"
    "tools/wasm/tests/results.mjs"
  ];
  # The workflow runs this candidate-level fixture check for every suite.
  wasmCandidateTests = paths [
    "tools/wasm/tests/vector-access.sh"
    "tools/wasm/tests/vector-access.rt"
    "tools/wasm/tests/vector-access.mjs"
  ];
  # stage.test.mjs runs only in the integration branch.
  wasmScripts = paths [
    ".github/scripts/runner.sh"
    ".github/scripts/wasm-check.sh"
    ".github/scripts/wasm-suite.sh"
    ".github/workflows/wasm.yml"
  ];
  wasmIntegrationScripts = paths [
    ".github/scripts/release.test.mjs"
    ".github/scripts/open-antt.awk"
    ".github/workflows/release.yml"
    "antt/docs/soundness-record.md"
  ];
  wasmAllTests = paths [ "tools/wasm/tests" ];
  nonIntegrationSuiteFiles = {
    wasm-linked = paths [
      "tools/wasm/tests/mir.test.mjs"
      "tools/wasm/tests/statics.test.mjs"
      "tools/wasm/tests/divergence.test.mjs"
      "tools/wasm/tests/word-proof.test.mjs"
      "tools/wasm/tests/counter-proof.test.mjs"
      "tools/wasm/tests/static-run.mjs"
      "tools/wasm/tests/static-pointer.antt"
      "tools/wasm/tests/counter/main.rt"
      "tools/wasm/tests/counter/expected.txt"
      "tools/wasm/tests/counter/buffer.antt"
    ];
    wasm-finite = paths [
      "tools/wasm/tests/finite-proof.test.mjs"
      "tools/wasm/tests/workers.mjs"
      "tools/wasm/tests/counter/growth.mjs"
      "tools/wasm/tests/worker-output.antt"
    ];
    wasm-orders = paths [
      "tools/wasm/tests/finite-proof.test.mjs"
      "tools/wasm/tests/workers.mjs"
      "tools/wasm/tests/counter/growth.mjs"
      "tools/wasm/tests/worker-output.antt"
    ];
    wasm-execution = paths [
      "tools/wasm/tests/entry.test.mjs"
      "tools/wasm/tests/proof.test.mjs"
      "tools/wasm/tests/address.test.mjs"
      "tools/wasm/tests/host-step.test.mjs"
      "tools/wasm/tests/casts.test.mjs"
      "tools/wasm/tests/counter/check.mjs"
      "tools/wasm/tests/counter/growth.mjs"
      "tools/wasm/tests/host-step.antt"
      "tools/wasm/tests/guarded-store.antt"
      "tools/wasm/tests/worker-run.antt"
      "tools/wasm/tests/worker.wat"
      "tools/wasm/tests/casts"
      "tools/wasm/tests/counter/main.rt"
      "tools/wasm/tests/counter/expected.txt"
      "tools/wasm/tests/counter/buffer.antt"
    ];
    wasm-counter = paths [ "tools/wasm/tests/counter" ];
  };
  wasmSuiteTestEntrypoints = lib.fileset.unions [
    (paths [
      "tools/wasm/tests/mir.test.mjs"
      "tools/wasm/tests/statics.test.mjs"
      "tools/wasm/tests/divergence.test.mjs"
      "tools/wasm/tests/word-proof.test.mjs"
      "tools/wasm/tests/counter-proof.test.mjs"
      "tools/wasm/tests/finite-proof.test.mjs"
      "tools/wasm/tests/entry.test.mjs"
      "tools/wasm/tests/proof.test.mjs"
      "tools/wasm/tests/address.test.mjs"
      "tools/wasm/tests/host-step.test.mjs"
      "tools/wasm/tests/casts.test.mjs"
    ])
    (paths [
      "tools/wasm/tests/archive.mjs"
      "tools/wasm/tests/fixture.mjs"
      "tools/wasm/tests/installer.sh"
      "tools/wasm/tests/validate-report.mjs"
    ])
    # The counter suite replays refinement.mjs, while the integration suite
    # consumes counter source/data directly in address and acceptance tests.
    (paths [ "tools/wasm/tests/counter/refinement.mjs" ])
  ];
  suiteFiles = nonIntegrationSuiteFiles // {
    # integration is the default wasm-check.sh branch. It runs the broad
    # integration tests, while the other suites are independently scheduled.
    wasm-integration = lib.fileset.difference wasmAllTests wasmSuiteTestEntrypoints;
  };
  spec = {
    tolk = paths [ "spec/tolk.spec.md" ];
    accounting = paths [ "spec/tolk.accounting.spec.md" ];
    tvm = paths [ "spec/tvm.spec.md" "spec/k.spec.md" ];
  };
  tvm = withoutReadmes "tools/tvm";
  tvmModel = withoutReadmes "tvm-model";
  rattleStageReadme = paths [ "rattle/README.md" ];
  anttAction = paths [ ".github/actions/antt" ];
  anttWorkflow = paths [ ".github/actions/antt" ".github/workflows/antt.yml" ];
  tvmScripts = paths [
    ".github/scripts/runner.sh"
    "tools/tolk/package.json"
    "tools/tolk/package-lock.json"
  ];
  releaseInputs = paths [
    ".github/scripts/runner.sh"
    "docs/install"
    "tools/tolk/tests/compat/installer.sh"
    "tools/wasm/tests/installer.sh"
    "tools/wasm/tests/fixture.mjs"
    "tools/wasm/tests/archive.mjs"
    "tools/wasm/tests/results.mjs"
    "spec/wasm/pilot.tsv"
    "antt/docs/soundness-record.md"
    ".github/scripts/release.test.mjs"
    ".github/scripts/open-antt.awk"
    ".github/scripts/wasm-package.sh"
    ".github/workflows/release.yml"
  ];
  callerInputs = lib.fileset.unions [
    (paths [
      ".github/scripts/runner.sh"
      "docs/install"
      "tools/contract-upgrade"
      ".bazelversion"
    ])
    (optionalTree ".rattle-version")
    (optionalTree ".rattle-build.json")
  ];
in {
  inherit antt rattleProject rattleCompiler x86Model wasmRattleSupport wasmFirstPrograms bazelImpact tolkCompilerTool tolkCore tolkTvmShared tolkUnit tolkAcceptance
    anttNotices tolkAccounting tolkScripts tolkUnitScripts wasm wasmFixture wasmCandidateTests
    wasmScripts wasmIntegrationScripts suiteFiles spec tvm tvmModel
    rattleStageReadme anttAction anttWorkflow tvmScripts releaseInputs callerInputs;
}
