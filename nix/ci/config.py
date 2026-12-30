"""Check repository metadata without installing a service or applying network rules."""

import configparser
import json
from pathlib import Path
import shutil
import subprocess
import tempfile

import yaml


def require(value, message):
    if not value:
        raise ValueError(message)


def metadata(root):
    for path in sorted(root.rglob("*.yml")):
        data = yaml.safe_load(path.read_text())
        require(isinstance(data, dict) and data, f"invalid YAML mapping in {path}")
        if path.name == "dependabot.yml":
            require(data.get("version") == 2 and data.get("updates"), "missing Dependabot updates")
        elif path.parent.name == "ISSUE_TEMPLATE":
            if path.name == "config.yml":
                require(isinstance(data.get("blank_issues_enabled"), bool), "missing issue policy")
            else:
                require(data.get("name") and data.get("description") and data.get("body"),
                        f"incomplete issue form in {path}")
                names = [entry["id"] for entry in data["body"] if "id" in entry]
                require(len(names) == len(set(names)), f"duplicate issue field in {path}")


def runner(root):
    for extension, field in (("service", "ExecStart"), ("socket", "ListenStream"),
                             ("timer", "OnActiveSec")):
        for path in root.glob(f"*.{extension}"):
            unit = configparser.ConfigParser(interpolation=None, strict=False)
            unit.read_string(path.read_text())
            require(unit["Unit"]["Description"] and unit[extension.title()][field],
                    f"incomplete runner unit in {path}")
    rules = (root / "network.nft").read_text()
    require("jump egress" in rules and "chain egress {" in rules
            and rules.count("{") == rules.count("}"), "incomplete runner network configuration")


def ignored_outputs():
    with tempfile.TemporaryDirectory() as work:
        subprocess.run(["git", "init", "-q", work], check=True)
        for ignore in Path(".").rglob(".gitignore"):
            target = Path(work) / ignore
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ignore, target)
        for generated in ("tools/ci/target/debug/rattle-ci", "tools/contracts/target/release",
                          "tools/contracts/model/bazel-bin", "tools/tolk/node_modules/.bin/tool",
                          "tools/tolk/research/evaa/reference/node_modules/tool"):
            subprocess.run(["git", "check-ignore", "-q", "--no-index", "--", generated],
                           cwd=work, check=True)


def tolk_resources(root):
    """Validate fixtures for the standalone guard and EVAA reference commands."""
    fmt = json.loads((root / ".prettierrc").read_text())
    require(isinstance(fmt, dict) and fmt, "empty Prettier configuration")
    fixtures = root / "fixtures"
    require((fixtures / ".bazelversion").read_text().strip() == Path(".bazelversion").read_text().strip(),
            "guard and repository Bazel versions differ")
    guard = fixtures / "guard"
    require('name = "guard"' in (guard / "BUILD.bazel").read_text(), "missing guard target")
    require("if last < q { 1 } else { 0 }" in (guard / "src/lib.rt").read_text(),
            "guard mutation no longer matches the fixture")
    for folder in ("specs", "proofs"):
        require("fresh" in (guard / folder / "Lib.antt").read_text(), f"missing guard {folder}")
    ref = root / "research/evaa/reference"
    deps = json.loads((ref / "package.json").read_text())["dependencies"]
    locked = json.loads((ref / "package-lock.json").read_text())["packages"]
    require(deps == locked[""]["dependencies"], "EVAA reference lock differs from package.json")
    require(locked["node_modules/@ton-community/func-js"]["version"] == deps["@ton-community/func-js"],
            "EVAA reference compiler version mismatch")
    require('import "books"' in (ref / "positions.tolk.in").read_text(), "missing positions fixture import")


if __name__ == "__main__":
    metadata(Path(".github"))
    runner(Path(".github/runner"))
    ignored_outputs()
    tolk_resources(Path("tools/tolk"))
