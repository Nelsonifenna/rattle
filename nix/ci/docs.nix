{ pkgs, root, tools, ... }:

let
  lib = pkgs.lib;
  fileset = lib.fileset;
  validator = root + "/nix/ci/docs/validate.py";
  tests = root + "/nix/ci/docs/test_validate.py";
  matrixPath = root + "/tools/contracts/acceptance/matrix.json";
  matrix = builtins.fromJSON (builtins.readFile matrixPath);
  evidencePaths = lib.unique (lib.concatMap
    (row: map
      (reference: root + ("/" + builtins.head (lib.splitString "#" reference)))
      (row.evidence or []))
    matrix.rows);

  specDirectory = builtins.readDir (root + "/spec");
  mainSpec = builtins.readFile (root + "/spec/wasm-contracts.spec.md");
  wcSpecNames = lib.filter
    (name: lib.hasPrefix "wasm." name && lib.hasSuffix ".spec.md" name
      && lib.hasInfix ("](" + name) mainSpec)
    (builtins.attrNames specDirectory);
  wcSpecPaths = map (name: root + ("/spec/" + name)) wcSpecNames
    ++ [
      (root + "/spec/wasm-contracts.spec.md")
      (root + "/spec/evm.spec.md")
    ];

  linkTargets = [
    (root + "/ci.bzl")
    (root + "/docs/llms.txt")
    (root + "/skills/rattle-contract/SKILL.md")
    (root + "/tools/contracts/README.md")
    (root + "/tools/contracts/src/main.rs")
    (root + "/tools/contracts/acceptance/audit.py")
  ];

  wcInputPaths = lib.unique ([
    validator
    tests
    matrixPath
  ] ++ wcSpecPaths ++ linkTargets);

  wcSources = fileset.toSource {
    inherit root;
    fileset = fileset.unions wcInputPaths;
  };

  trackedPaths = builtins.toFile "rattle-wc-input-paths.txt"
    (lib.concatStringsSep "\n"
      (map
        (path: lib.removePrefix (toString root + "/") (toString path))
        (lib.unique (wcInputPaths ++ evidencePaths))));

  documentationInputs = [
    (fileset.fileFilter (file: file.hasExt "md") root)
    validator
    tests
    (root + "/.github/workflows/documentation.yml")
    (root + "/.github/scripts/preview/browser.cjs")
    (root + "/tools/ci/src/documentation.rs")
    (root + "/docs")
    (fileset.maybeMissing (root + "/guide"))
    (root + "/antt/docs/images")
    (root + "/antt/docs/primer")
    (root + "/antt/docs/slow-checks/toys")
  ];

  documentationSources = fileset.toSource {
    inherit root;
    fileset = fileset.unions documentationInputs;
  };

  documentation = pkgs.runCommand "rattle-documentation" {
    src = documentationSources;
    nativeBuildInputs = [ pkgs.python3 pkgs.bash pkgs.nodejs-slim_24 ];
    dontUnpack = true;
  } ''
    export PYTHONDONTWRITEBYTECODE=1
    python3 "$src/nix/ci/docs/validate.py" docs "$src"
    bash -n "$src/antt/docs/slow-checks/toys/run-all.sh"
    test -s "$src/antt/docs/slow-checks/toys/RESULTS.txt"
    test -f "$src/docs/.nojekyll"
    node --check "$src/.github/scripts/preview/browser.cjs"
    for file in "$src"/docs/preview/*.js; do
      if test -f "$file"; then node --check "$file"; fi
    done
    if test -d "$src/guide"; then
      (
        cd "$src"
        while IFS= read -r -d "" script; do bash -n "$script"; done < <(find guide -name '*.sh' -print0)
        while IFS= read -r -d "" script; do node --check "$script"; done < <(find guide \( -name '*.mjs' -o -name '*.js' \) -print0)
        node guide/index.mjs
      )
    fi
    python3 - "$src" <<'PY'
    import json
    import sys
    import xml.etree.ElementTree as ET
    from pathlib import Path

    root = Path(sys.argv[1])
    for image in root.rglob("*.svg"):
        if ET.parse(image).getroot().tag.split("}")[-1] != "svg":
            raise SystemExit(f"Invalid SVG root in {image}")
    for example in (root / "antt/docs/primer", root / "antt/docs/slow-checks/toys"):
        project = json.loads((example / "antt-project.json").read_text())
        sources = list((example / "src").glob("*.antt"))
        if not project.get("name") or not sources or not all(p.read_text().strip() for p in sources):
            raise SystemExit(f"Incomplete AnTT example in {example}")
    PY
    touch "$out"
  '';

  wcSpec = pkgs.runCommand "rattle-wc-specification" {
    src = wcSources;
    tracked = trackedPaths;
    nativeBuildInputs = [ pkgs.python3 ];
    dontUnpack = true;
  } ''
    export PYTHONDONTWRITEBYTECODE=1
    cd "$src"
    python3 -m unittest discover -s nix/ci/docs -p 'test_validate.py' -v
    python3 nix/ci/docs/validate.py wc "$src" "$tracked"
    touch "$out"
  '';
in
{
  inherit documentation;
  wc-spec = wcSpec;
}
