{ root, lib, obligations }:

let
  # Native jobs still run on GitHub. Include the actual commands and pinned
  # actions in their derivations without coupling all jobs to a workflow edit.
  # The workflow uses exactly two spaces before a job ID. Fail closed if its
  # layout changes. Aliases in a native job need the anchor as an input too.
  workflow = builtins.readFile (root + "/.github/workflows/checks.yml");
  sections = lib.splitString "\njobs:\n" workflow;
  header = builtins.head sections;
  blocks = builtins.split "\n  ([A-Za-z0-9_-]+):\n" ("\n" + builtins.elemAt sections 1);
  entries = builtins.genList (i: {
    name = builtins.head (builtins.elemAt blocks (2 * i + 1));
    value = builtins.elemAt blocks (2 * i + 2);
  }) (builtins.div (builtins.length blocks) 2);
  jobs = builtins.listToAttrs entries;
  installBlocks = lib.splitString "        with: &nix_install\n" jobs.changes;
  install = assert builtins.length installBlocks == 2;
    builtins.head (lib.splitString "\n      - " (builtins.elemAt installBlocks 1));
  jobFor = key:
    if lib.hasPrefix "wasm-" key then "wasm"
    else if builtins.elem key [ "unit" "acceptance" "accounting" ] then "tolk"
    else { callers = "caller-contracts"; antt = "kernels"; }.${key} or key;
  recipe = key:
    let
      job = jobFor key;
      block = jobs.${job} or (throw "No GitHub job for native check ${key}");
      text = if job == "graph" then
        lib.replaceStrings [ "        with: *nix_install" ] [ ("        with:\n" + install) ] block
        else block;
    in
    assert lib.hasInfix "    needs:" text;
    assert lib.all (line: builtins.match ".*[ :][*][A-Za-z_][A-Za-z_0-9-]*[ ]*" line == null)
      (lib.splitString "\n" text);
    builtins.hashString "sha256" (header + "\n" + job + "\n" + text);
in
assert builtins.length sections == 2;
assert builtins.length entries == builtins.length (builtins.attrNames jobs);
lib.mapAttrs (key: drv: drv.overrideAttrs (_: {
  rattleNativeRecipe = recipe key;
})) obligations
