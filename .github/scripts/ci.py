"""Select checks from the complete change, including both sides of renames."""

import os
from pathlib import Path
import subprocess
import sys

COMPILER = ("antt/", "rattle/", "x86-model/")
# Auxiliary programs outside the Cargo workspace and bootstrap inputs
PYTHON_TOOLS = (
    "antt/bench/workload/", "antt/mathlib/tools/", "antt/tools/",
    "antt/third_party/cctt/bench/", "antt/third_party/smalltt/bench/",
)
JAVA_DEMO = "x86-model/x86-examples/java/Demo.java"
TOLK = {"unit", "acceptance", "accounting"}
# Only these guides can skip their usual checks when the examples stay intact.
TOLK_GUIDES = {
    "tools/tolk/README.md", "tools/tolk/ACCEPTANCE.md",
    "tools/tolk/examples/single/README.md", "tools/tolk/examples/pair/README.md",
    "tools/tolk/research/accounting/README.md", "tools/tolk/research/evaa/README.md",
    "tools/tolk/research/moon/README.md",
}
SKILL_GUIDES = {
    "skills/rattle/SKILL.md", "skills/antt/SKILL.md", "skills/rattle-contract/SKILL.md",
    "skills/rattle-wasm/SKILL.md", "skills/rattle-tolk/SKILL.md",
}
GUIDES = TOLK_GUIDES | {
    "tools/contracts/README.md", "tools/contracts/adapters/acki/stand/README.md",
    "tools/contract-upgrade/README.md", "tools/wasm/README.md",
    "tools/wasm/examples/credit/README.md", "tools/wasm/tests/ffi/README.md",
}
ALL = {
    "lint": "Workflow and shell lint",
    "python": "CI tests and Python coverage",
    "helpers": "AnTT Python tools",
    "java": "Java demo",
    "bootstrap": "Bootstrap isolation and generated files",
    "antt": "Cargo check for AnTT",
    "installer": "Installer and rollback",
    "contracts": "Contract evidence and offline replay",
    "callers": "Rattle caller contract regressions",
    "unit": "Tolk unit tests and TypeScript coverage",
    "acceptance": "Tolk acceptance",
    "accounting": "Tolk settlement and replay",
    "tvm": "TVM instruction inventory and reference captures",
    "wasm": "WASM hosts and browsers",
}


def diff(base, *paths):
    raw = subprocess.check_output(["git", "diff", "--name-only", "-z", "--no-renames",
                                   "--ignore-submodules=none", base, "HEAD", "--", *paths])
    return [os.fsdecode(name) for name in raw.split(b"\0") if name]


def auxiliary(path):
    return path == JAVA_DEMO or (
        path.endswith(".py") and path.startswith(PYTHON_TOOLS)
        and not path.startswith("antt/tools/agda2antt/")
    )


def compiler_changed(base):
    return any(not auxiliary(path) for path in diff(base, *COMPILER))


def guide_examples(revision, path):
    # The selection job checks out only .github, so read both blobs from Git.
    if path.startswith("docs/"):
        # A new or deleted Markdown page has no examples on the missing side.
        # Distinguish an absent path from a failed object lookup.
        if not subprocess.check_output(["git", "--literal-pathspecs", "ls-tree", "-z",
                                        revision, "--", path]):
            return []
    data = subprocess.check_output(["git", "cat-file", "blob", f"{revision}:{path}"],
                                   stderr=subprocess.DEVNULL)
    if b"\0" in data:
        return None
    fences = {"```bash", "```sh", "```js", "```json", "```text", "```http"}
    if path in SKILL_GUIDES:
        fences.update({"```", "```antt", "```rattle"})
    examples = []
    inside = False
    for line in data.decode("utf-8").split("\n"):
        # Restrict the shortcut to the simple fences used by these guides.
        if "```" in line or "~~~" in line:
            if inside and line != "```":
                return None
            if not inside and line not in fences:
                return None
            inside = not inside
            examples.append(line)
        elif inside:
            examples.append(line)
        elif line.startswith(("    ", "\t")):
            return None
    return None if inside or (not examples and path in TOLK_GUIDES) else examples


def prose_only(base, path):
    try:
        before = guide_examples(base, path)
        return before is not None and before == guide_examples("HEAD", path)
    except (UnicodeDecodeError, subprocess.CalledProcessError):
        # Added, removed or unreadable guides keep the normal path selection.
        return False


def affected(path):
    if path in {".github/workflows/cargo-workspaces.yml", ".github/scripts/cargo-workspaces.sh"}:
        # The dedicated Cargo workflow checks the manifests independently.
        return {"lint"}
    if path.startswith("tools/contract-upgrade/"):
        return {"callers"}
    if path.startswith(("tools/tvm/", "tvm-model/")) or path in {"spec/tvm.spec.md", "spec/k.spec.md"}:
        return {"tvm"}
    if path in {
        "tools/tolk/src/json.ts", "tools/tolk/src/acton.ts", "tools/tolk/src/trace.ts",
        "tools/tolk/src/artifact.ts", "tools/tolk/src/types.ts",
        "tools/tolk/package.json", "tools/tolk/package-lock.json",
    } or path.startswith("tools/tolk/examples/single/"):
        return TOLK | {"tvm"}
    if path in {
        "README.md", "CHANGELOG.md", "CONTRIBUTING.md", "SECURITY.md", "docs/.nojekyll",
        "docs/index.html", "docs/index.md", "docs/rattle.svg", "docs/llms.txt",
        "docs/social/preview.svg", "spec/wasm.spec.md",
    }:
        return set()
    if path == "spec/wasm-contracts.spec.md" or path.startswith(("tools/contracts/", "skills/rattle-contract/")):
        return {"contracts"}
    if auxiliary(path):
        return {"java"} if path == JAVA_DEMO else {"helpers"}
    if path.startswith(COMPILER):
        checks = {"bootstrap", "acceptance", "accounting", "wasm"}
        if path.startswith("antt/"):
            checks.update({"antt", "tvm"})
        if path.startswith("rattle/tests/first_programs/"):
            checks.add("installer")
        return checks
    if path == "docs/install":
        return {"installer", "callers"}
    if path in {"tools/tolk/tests/compat/installer.sh", "tools/wasm/tests/installer.sh",
                "tools/wasm/tests/fixture.mjs"}:
        return {"installer"}
    # The installer fixture hashes real WASM cases and their expected results
    if path in {
        "spec/wasm/pilot.tsv", "tools/wasm/tests/archive.mjs", "tools/wasm/tests/results.mjs",
        "tools/wasm/tests/validate-report.mjs",
    } or path.startswith(("tools/wasm/tests/counter/", "tools/wasm/vendor/diagnostic/")):
        return {"wasm", "installer"}
    if path.startswith(("tools/wasm/", "spec/wasm/")):
        return {"wasm"}
    if path in {
        "spec/tolk.spec.md", "tools/tolk/tests/check.sh", "tools/tolk/tests/compat/accounting.sh",
    } or (path.startswith("tools/tolk/tests/") and path.endswith(".test.ts")):
        return {"unit"}
    if path.startswith("tools/tolk/research/accounting/") or path in {
        "tools/tolk/tests/compat/settlement.ts", "tools/tolk/tests/compat/settlement-proof.ts",
        "tools/tolk/tests/compat/register-cases.ts", "tools/tolk/tests/compat/register-replay.ts",
    }:
        return {"unit", "accounting"}
    if path == "tools/tolk/tests/compat/compiler.sh":
        return {"python"}
    if path == "tools/tolk/tests/acceptance.ts" or path.startswith("tools/tolk/tests/limits/"):
        return {"unit", "acceptance"}
    if path.startswith("tools/tolk/") or path.startswith("spec/tolk"):
        return TOLK
    if path in {".github/workflows/checks.yml", ".github/scripts/ci.py"}:
        return set(ALL)
    if path in {".github/workflows/tolk.yml", ".github/scripts/tolk-tools.sh",
                ".github/scripts/tolk-compiler.sh", ".github/scripts/tolk-package.sh"}:
        return TOLK | {"lint", "python", "installer"}
    if path in {".github/workflows/wasm.yml", ".github/scripts/wasm-check.sh",
                ".github/scripts/wasm-package.sh"}:
        return {"lint", "wasm", "installer"}
    if path in {".github/scripts/package.sh", ".github/scripts/verify_build.py"}:
        return {"lint", "python", "installer", "acceptance", "accounting"}
    if path == ".github/workflows/release.yml":
        return {"lint", "python", "installer"}
    if path == ".github/scripts/runner.sh":
        return {"lint", "acceptance", "accounting", "wasm"}
    if path == ".coveragerc":
        return {"python"}
    if path.startswith(".github/scripts/") and path.endswith(".py"):
        return {"python"}
    if path.startswith(".github/runner/"):
        return {"lint", "python"}
    if path in {".github/workflows/sync.yml", ".github/workflows/pages.yml",
                ".github/actionlint.yaml", ".github/scripts/stage1.sh"}:
        return {"lint"}
    return None


def merge_base_for_pr(head):
    # The event base can lag behind the main revision GitHub actually merged.
    # Only use the first parent if the second matches the submitted PR head.
    parents = subprocess.check_output(["git", "show", "-s", "--format=%P", "HEAD"],
                                      text=True).split()
    if len(parents) != 2 or parents[1] != head:
        raise ValueError("Unexpected PR merge parents")
    return parents[0]


def plan(event, base, wasm, *, pr_head=None):
    reasons = {}
    guide_checks = set()
    if event not in {"pull_request", "push"}:
        reasons = dict.fromkeys(ALL, "Manual run")
    else:
        try:
            if event == "pull_request" and pr_head is not None:
                base = merge_base_for_pr(pr_head)
            if not base or not base.strip("0"):
                raise ValueError("No previous commit")
            for path in diff(base):
                # Keep the full fallback for unfamiliar examples and non-Markdown inputs.
                guide = path in SKILL_GUIDES or (path.startswith("docs/") and path.endswith(".md"))
                if guide and prose_only(base, path):
                    continue
                checks = affected(path)
                if checks is None:
                    reasons = dict.fromkeys(ALL, "Unclassified change")
                    break
                if path in GUIDES and prose_only(base, path):
                    guide_checks.update(checks)
                    continue
                for check in checks:
                    reasons.setdefault(check, "Input changed")
        except (ValueError, subprocess.CalledProcessError):
            reasons = dict.fromkeys(ALL, "Diff unavailable")
    # Keep the existing push policy: model checks run on PRs and manual runs
    skipped = dict.fromkeys(guide_checks - reasons.keys(), "Guide examples unchanged")
    if event == "push":
        skipped.update(dict.fromkeys(("acceptance", "accounting", "wasm"), "PR or manual run only"))
    return {
        key: (key in reasons and key not in skipped, skipped.get(key, reasons.get(key, "Inputs unchanged")))
        for key in ALL if wasm or key != "wasm"
    }


def report(decisions, outputs, summary):
    print("## CI selection\n\n| Check | Decision | Reason |\n|---|---|---|", file=summary)
    for key, (run, reason) in decisions.items():
        print(f"{key}={str(run).lower()}", file=outputs)
        print(f"| {ALL[key]} | {'Run' if run else 'Skip'} | {reason} |", file=summary)


def check_helpers():
    for folder in PYTHON_TOOLS:
        for path in Path(folder).rglob("*.py"):
            if auxiliary(str(path)):
                compile(path.read_bytes(), str(path), "exec")


if __name__ == "__main__":
    if sys.argv[1:2] == ["compiler"]:
        print(str(not compiler_changed(sys.argv[2])).lower())
    elif sys.argv[1:] == ["helpers"]:
        check_helpers()
    else:
        decisions = plan(os.environ["GITHUB_EVENT_NAME"], os.environ.get("BASE_SHA"), "--wasm" in sys.argv,
                         pr_head=os.environ.get("PR_HEAD_SHA", ""))
        with (open(os.environ["GITHUB_OUTPUT"], "a") as out,
              open(os.environ["GITHUB_STEP_SUMMARY"], "a") as summary):
            report(decisions, out, summary)
