"""Cross-module dependencies of the GitHub jobs. Bazel follows reverse edges."""

# Nested workspaces own their build targets. These labels describe their public
# inputs, including those that no longer exist on the tested side of a diff.
_FILES = {
    "kernels": [
        ".github/actions/antt/action.yml",
        ".github/workflows/antt.yml",
    ],
    "archive": [
        "tools/tolk/tests/compat/installer.sh",
        "tools/wasm/tests/installer.sh",
        "tools/wasm/tests/fixture.mjs",
    ],
    "contract": [
        "spec/wasm-contracts.spec.md",
        "spec/wasm.avm.spec.md",
        "spec/wasm.near.spec.md",
    ],
    "sdk": [".github/scripts/avm-sdk.sh"],
    "install": [
        "docs/install",
    ],
    "limits": [
        "tools/tolk/tests/acceptance.ts",
    ],
    "machine": [
        "spec/tvm.spec.md",
        "spec/k.spec.md",
    ],
    "notes": [
        ".github/scripts/release.test.mjs",
        ".github/scripts/open-antt.awk",
    ],
    "package": [
        ".github/scripts/verify_build.py",
    ],
    "release_ci": [
        ".github/workflows/release.yml",
        ".github/scripts/promote.sh",
        ".github/scripts/wasm-report.sh",
    ],
    "runner": [
        ".github/scripts/runner.sh",
    ],
    "scripts": [
        "tools/tolk/tests/compat/compiler.sh",
    ],
    "settlement": [
        "tools/tolk/tests/compat/settlement.ts",
        "tools/tolk/tests/compat/settlement-proof.ts",
        "tools/tolk/tests/compat/register-cases.ts",
        "tools/tolk/tests/compat/register-replay.ts",
    ],
    "shared": [
        "tools/tolk/src/json.ts",
        "tools/tolk/src/acton.ts",
        "tools/tolk/src/trace.ts",
        "tools/tolk/src/artifact.ts",
        "tools/tolk/src/types.ts",
        "tools/tolk/package.json",
        "tools/tolk/package-lock.json",
    ],
    "tolk_ci": [
        ".github/workflows/tolk.yml",
        ".github/scripts/tolk-tools.sh",
        ".github/scripts/tolk-compiler.sh",
        ".github/scripts/tolk-package.sh",
    ],
    "unit_test": [
        "spec/tolk.spec.md",
        "tools/tolk/tests/check.sh",
        "tools/tolk/tests/compat/accounting.sh",
    ],
    "wasm_ci": [
        ".github/workflows/wasm.yml",
        ".github/scripts/wasm-check.sh",
        ".github/scripts/wasm-suite.sh",
        ".github/scripts/wasm-package.sh",
    ],
    "wasm_fixture": [
        "spec/wasm/pilot.tsv",
        "tools/wasm/tests/archive.mjs",
        "tools/wasm/tests/results.mjs",
        "tools/wasm/tests/validate-report.mjs",
    ],
    "workflow": [
        ".github/workflows/cargo-workspaces.yml",
        ".github/workflows/codeql.yml",
        ".github/scripts/cargo-workspaces.sh",
        ".github/workflows/documentation.yml",
        ".github/workflows/lighthouse.yml",
        ".github/workflows/sync.yml",
        ".github/workflows/pages.yml",
        ".github/scripts/stage1.sh",
    ],
}

_COMPONENTS = {
    # Keep one GitHub job for PR reuse. Each step follows its own inputs.
    "contracts_rust": ["contract", "contract_driver", "history", "rust_tests"],
    "contracts_package": ["contract", "contract_driver", "history", "history_schema", "packaging"],
    "contracts_inspection": ["contract", "inspection", "history_schema"],
    "contracts_schedules": ["contract", "schedules"],
    "contracts_metered": ["contract", "contract_driver", "sdk", "metered", "routing_helpers"],
    "contracts_deliveries": ["contract", "contract_driver", "sdk", "avm_start", "peers", "routing_helpers", "router", "deliveries"],
    "contracts_shellnet": ["contract", "sdk", "avm_start", "peers", "routing_helpers", "router", "probe_helpers", "shellnet"],
    "contracts_limits": ["contract", "sdk", "avm_start", "routing_helpers", "probe_helpers", "avm_limits"],
    "contracts_probes": ["contract", "routing_helpers", "probe_helpers", "probe_tests"],
    "compiler": ["antt_source", "native"],
    "models": ["compiler", "tolk", "runner", "package"],
    "tolk": ["shared", "runtime", "tolk_ci"],
    "release": ["release_ci", "tolk_ci", "package"],
    "wasm_runtime": ["kernels", "compiler", "notes", "runner", "wasm_ci", "wasm_fixture", "host"],
}

_CHECKS = {
    "lint": ["sdk", "kernels", "workflow", "release", "runner", "wasm_ci", "ci"],
    "python": ["scripts", "release", "ci"],
    "helpers": ["auxiliary"],
    "java": ["demo"],
    "bootstrap": ["compiler"],
    "antt": ["antt_source"],
    "installer": ["install", "release", "notes", "wasm_fixture", "wasm_ci", "archive"],
    "contracts": ["audit"] + [name for name in _COMPONENTS if name.startswith("contracts_")],
    "callers": ["install", "caller"],
    "unit": ["tolk", "unit_test", "settlement", "limits"],
    "acceptance": ["models", "limits"],
    "accounting": ["models", "settlement"],
    "tvm": ["kernels", "shared", "machine", "antt_source"],
}

_SUITES = {
    "integration": "arithmetic echo-proof echo exports ffi fma foreign library preview profile pure results source stage threads wasi",
    "linked": "mir statics divergence word-proof counter-proof",
    "finite": "finite-proof",
    "orders": "finite-proof",
    "execution": "entry proof address host-step casts",
    "counter": "",
}

def ci_graph():
    """Expose the job graph to bazel query without loading the compiler."""
    sources = {}
    for deps in _COMPONENTS.values() + _CHECKS.values():
        for dep in deps:
            if dep not in _COMPONENTS:
                sources[dep] = True
    for name in sources:
        files = _FILES.get(name, [])
        if name == "scripts":
            files = files + native.glob([".github/scripts/*.py"], exclude = _FILES["package"], allow_empty = True)
        if name == "runtime":
            files = files + native.glob(["tools/tolk/src/**/*.ts"], exclude = _FILES["shared"], allow_empty = True)
        if name == "machine":
            files = files + native.glob(["tools/tvm/**/*.ts"], exclude = ["tools/tvm/node_modules/**"], allow_empty = True)
        native.filegroup(name = name, srcs = files)
    for name, deps in _COMPONENTS.items():
        native.filegroup(name = name, srcs = deps)
    jobs = []
    for name, deps in _CHECKS.items():
        native.filegroup(name = "check_" + name, srcs = deps)
        jobs.append("check_" + name)
    suites = []
    for suite, tests in _SUITES.items():
        files = ["tools/wasm/tests/" + test + ".test.mjs" for test in tests.split(" ") if test]
        native.filegroup(name = "suite_" + suite, srcs = ["wasm_runtime"] + files)
        suites.append("suite_" + suite)
    native.filegroup(name = "check_wasm", srcs = suites)
    native.filegroup(name = "checks", srcs = jobs + ["check_wasm"])
