"""Local integration checks for signed Nix transfer bundles.

Run directly for a self-contained local integration check, or set
RATTLE_NIX_LAB to place its temporary files under an existing disposable lab.
On GitHub Actions the installed Nix daemon builds the two fixtures.
Imports always use fresh local stores and a file cache.
"""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[3] / ".github/scripts/nix-transfer.sh"
NIX_CONFIG = (
    "experimental-features = nix-command flakes\n"
    "sandbox = true\n"
    "sandbox-fallback = false\n"
    "substituters =\n"
)


class SignedTransfer(unittest.TestCase):
    def run_cmd(self, args, *, cwd, store, extra=None, check=True):
        env = dict(os.environ)
        for key in tuple(env):
            if key.startswith("ATTIC_"):
                del env[key]
        env.update(
            NIX_CONFIG=NIX_CONFIG,
            RUNNER_TEMP=str(cwd),
            GITHUB_RUN_ID="92741",
            GITHUB_RUN_ATTEMPT="2",
        )
        if store is not None:
            env["NIX_REMOTE"] = f"local?root={store}"
        if extra:
            env.update(extra)
        result = subprocess.run(
            args, cwd=cwd, env=env, text=True, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, check=False,
        )
        if check:
            self.assertEqual(result.returncode, 0, f"{args[0]} failed: {result.stderr}")
        return result

    def test_signed_transfer_accepts_only_trusted_intact_objects(self):
        lab = os.environ.get("RATTLE_NIX_LAB")
        if lab:
            temp_parent = Path(lab) / "copy-lab"
            temp_parent.mkdir(parents=True, exist_ok=True)
            temporary_directory = tempfile.TemporaryDirectory(
                prefix="signed-transfer-", dir=temp_parent
            )
        else:
            temporary_directory = tempfile.TemporaryDirectory(prefix="signed-transfer-ci-")

        with temporary_directory as temp:
            root = Path(temp)
            # Hosted Ubuntu runners restrict user namespaces. Let the installed
            # daemon sandbox the builds. The import clients never need to build.
            source = None if os.environ.get("GITHUB_ACTIONS") == "true" else root / "source"
            bundle = root / "bundle"
            if source is not None:
                source.mkdir()
            bundle.mkdir()

            built = self.run_cmd(
                ["nix", "build", "--no-link", "--print-out-paths", "--expr",
                 'derivation { name = "signed-transfer-fixture"; system = "x86_64-linux"; '
                 'builder = "/bin/sh"; args = [ "-c" "printf transfer-fixture > $out" ]; }'],
                cwd=bundle, store=source,
            )
            output = built.stdout.strip().splitlines()[-1]
            intermediate_built = self.run_cmd(
                ["nix", "build", "--no-link", "--print-out-paths", "--expr",
                 'derivation { name = "signed-transfer-intermediate"; system = "x86_64-linux"; '
                 'builder = "/bin/sh"; args = [ "-c" "printf intermediate-fixture > $out" ]; }'],
                cwd=bundle, store=source,
            )
            intermediate = intermediate_built.stdout.strip().splitlines()[-1]

            def path_info(path):
                result = self.run_cmd(
                    ["nix", "path-info", "--json", "--json-format", "1", path],
                    cwd=bundle, store=source,
                )
                return json.loads(result.stdout)[path]

            output_info = path_info(output)
            intermediate_info = path_info(intermediate)
            group_file = bundle / "group-1.json"
            group_file.write_text(json.dumps({
                "results": {"check": {
                    "out": output, "nar": output_info["narHash"],
                    "bytes": output_info["narSize"],
                    "intermediates": [
                        {"out": intermediate, "nar": intermediate_info["narHash"],
                         "bytes": intermediate_info["narSize"]},
                        {"out": intermediate, "nar": intermediate_info["narHash"],
                         "bytes": intermediate_info["narSize"]},
                        {"out": output, "nar": output_info["narHash"],
                         "bytes": output_info["narSize"]},
                    ],
                }},
            }))
            self.run_cmd(
                ["bash", str(SCRIPT), "export"], cwd=bundle, store=source,
                extra={"GITHUB_EVENT_NAME": "push", "GITHUB_REF": "refs/heads/main", "GROUP": "1"},
            )
            exported = json.loads(group_file.read_text())
            snapshot = {"receipts": [{**exported, "index": 1}]}

            def prepare_case(name, transfer_key=None):
                case = root / name
                (case / "transfer-1").mkdir(parents=True)
                shutil.copytree(bundle / "transfer-1/cache", case / "transfer-1/cache")
                case_group = dict(exported)
                if transfer_key is not None:
                    case_group["transferKey"] = transfer_key
                (case / "group-1.json").write_text(json.dumps(case_group))
                (case / "snapshot.json").write_text(
                    json.dumps({"receipts": [{**case_group, "index": 1}]})
                )
                return case

            positive = prepare_case("positive")
            positive_store = root / "positive-store"
            accepted = self.run_cmd(["bash", str(SCRIPT), "import"], cwd=positive,
                                    store=positive_store)
            self.assertEqual(
                (positive / "verified-paths").read_text(),
                "".join(path + "\n" for path in sorted({output, intermediate})),
            )
            self.assertIn("copying", accepted.stderr)
            self.assertEqual(accepted.stderr.count("copying path '"), 2)
            self.run_cmd(["nix", "path-info", output], cwd=positive, store=positive_store)

            without_intermediates = prepare_case("without-intermediates")
            exported_key = exported["transferKey"]
            legacy_group = {"transferKey": exported_key,
                            "results": [{"out": output, "nar": output_info["narHash"]}]}
            (without_intermediates / "group-1.json").write_text(json.dumps(legacy_group))
            (without_intermediates / "snapshot.json").write_text(
                json.dumps({"receipts": [{**legacy_group, "index": 1}]})
            )
            self.run_cmd(["bash", str(SCRIPT), "import"], cwd=without_intermediates,
                         store=root / "without-intermediates-store")
            self.assertEqual((without_intermediates / "verified-paths").read_text(), output + "\n")

            untrusted_key = root / "untrusted.public"
            self.run_cmd(
                ["nix-store", "--generate-binary-cache-key", "rattle-92741-2-1",
                 str(root / "untrusted.secret"), str(untrusted_key)],
                cwd=bundle, store=source,
            )
            untrusted = prepare_case("untrusted", untrusted_key.read_text().strip())
            rejected_key = self.run_cmd(["bash", str(SCRIPT), "import"], cwd=untrusted,
                                        store=root / "untrusted-store", check=False)
            self.assertNotEqual(rejected_key.returncode, 0, rejected_key.stdout + rejected_key.stderr)
            self.assertIn("lacks a signature by a trusted key", rejected_key.stderr)

            unsigned = prepare_case("unsigned-intermediate")
            intermediate_hash = intermediate.removeprefix("/nix/store/").split("-", 1)[0]
            intermediate_info_file = unsigned / "transfer-1/cache" / f"{intermediate_hash}.narinfo"
            intermediate_info_file.write_text("\n".join(
                line for line in intermediate_info_file.read_text().splitlines()
                if not line.startswith("Sig: ")
            ) + "\n")
            rejected_unsigned = self.run_cmd(["bash", str(SCRIPT), "import"], cwd=unsigned,
                                              store=root / "unsigned-store", check=False)
            self.assertNotEqual(rejected_unsigned.returncode, 0,
                                rejected_unsigned.stdout + rejected_unsigned.stderr)
            self.assertIn("lacks a signature by a trusted key", rejected_unsigned.stderr)

            broken = prepare_case("broken-intermediate")
            intermediate_info_file = broken / "transfer-1/cache" / f"{intermediate_hash}.narinfo"
            nar_relpath = next(
                line.removeprefix("URL: ") for line in intermediate_info_file.read_text().splitlines()
                if line.startswith("URL: ")
            )
            nar = broken / "transfer-1/cache" / nar_relpath
            with nar.open("r+b") as stream:
                stream.write(b"X")
            rejected_object = self.run_cmd(["bash", str(SCRIPT), "import"], cwd=broken,
                                           store=root / "broken-store", check=False)
            self.assertNotEqual(rejected_object.returncode, 0,
                                rejected_object.stdout + rejected_object.stderr)

            conflict = prepare_case("conflicting-intermediate")
            conflict_group = json.loads((conflict / "group-1.json").read_text())
            conflict_group["results"]["check"]["intermediates"][0]["nar"] = "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="
            (conflict / "group-1.json").write_text(json.dumps(conflict_group))
            (conflict / "snapshot.json").write_text(
                json.dumps({"receipts": [{**conflict_group, "index": 1}]})
            )
            rejected_conflict = self.run_cmd(["bash", str(SCRIPT), "import"], cwd=conflict,
                                              store=root / "conflict-store", check=False)
            self.assertNotEqual(rejected_conflict.returncode, 0,
                                rejected_conflict.stdout + rejected_conflict.stderr)
            self.assertIn("conflicting metadata for a store path", rejected_conflict.stderr)

            size_conflict = prepare_case("conflicting-intermediate-size")
            size_conflict_group = json.loads((size_conflict / "group-1.json").read_text())
            size_conflict_group["results"]["check"]["intermediates"][1]["bytes"] += 1
            (size_conflict / "group-1.json").write_text(json.dumps(size_conflict_group))
            (size_conflict / "snapshot.json").write_text(
                json.dumps({"receipts": [{**size_conflict_group, "index": 1}]})
            )
            rejected_size_conflict = self.run_cmd(
                ["bash", str(SCRIPT), "import"], cwd=size_conflict,
                store=root / "size-conflict-store", check=False,
            )
            self.assertNotEqual(rejected_size_conflict.returncode, 0,
                                rejected_size_conflict.stdout + rejected_size_conflict.stderr)
            self.assertIn("conflicting metadata for a store path", rejected_size_conflict.stderr)

            second_public = root / "second.public"
            self.run_cmd(
                ["nix-store", "--generate-binary-cache-key", "rattle-92741-2-2",
                 str(root / "second.secret"), str(second_public)],
                cwd=bundle, store=source,
            )
            cross_conflict = prepare_case("cross-receipt-conflict")
            (cross_conflict / "snapshot.json").write_text(json.dumps({
                "receipts": [
                    {**exported, "index": 1},
                    {"index": 2, "transferKey": second_public.read_text().strip(),
                     "results": {"other": {"out": output,
                                             "nar": "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA="}}},
                ]
            }))
            rejected_cross_conflict = self.run_cmd(
                ["bash", str(SCRIPT), "import"], cwd=cross_conflict,
                store=root / "cross-conflict-store", check=False,
            )
            self.assertNotEqual(rejected_cross_conflict.returncode, 0,
                                rejected_cross_conflict.stdout + rejected_cross_conflict.stderr)
            self.assertIn("conflicting NAR hashes", rejected_cross_conflict.stderr)


if __name__ == "__main__":
    unittest.main()
