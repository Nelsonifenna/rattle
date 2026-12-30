{ pkgs, root }:

let
  tools = import ./tools.nix { inherit pkgs root; };
  rust = import ./rust.nix { inherit pkgs root tools; };
  load = file:
    let module = import file;
    in module (builtins.intersectAttrs (builtins.functionArgs module) { inherit pkgs root tools rust; });
  repository = load ./repository.nix;
  native = import ./workflow.nix {
    inherit root;
    inherit (pkgs) lib;
    obligations = (load ./native.nix) // repository.native;
  };
  checks = pkgs.lib.foldl' (acc: group:
    assert pkgs.lib.intersectAttrs acc group == {};
    acc // group
  ) {} [
    rust.checks (load ./docs.nix) (load ./contracts.nix) (load ./contract-assets.nix)
    repository.checks
  ];
  paths = builtins.mapAttrs (_: drv: drv.drvPath);
  ciGraph = { checks = paths checks; native = paths native; };
in {
  inherit checks ciGraph;
  ciPlan = {
    graph = ciGraph;
    outputs = builtins.mapAttrs (_: drv: drv.outPath) checks;
    # A report need not retain its compiler or replay journals at runtime.
    # Only publish the declared intermediate results that were realized.
    intermediates = builtins.mapAttrs (_: drv:
      map (dependency: dependency.outPath) (drv.ciCache or [ ])) checks;
  };
}
