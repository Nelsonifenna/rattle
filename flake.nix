{
  description = "Rattle verification graph";
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/f7f330fe6e6c72b7a968c4863ceb3fbfb02eda01";
    rust-overlay = {
      url = "github:oxalica/rust-overlay/59def1d7dacad833286281f8bfa4c8da6a549088";
      inputs.nixpkgs.follows = "nixpkgs";
    };
  };
  outputs = { self, nixpkgs, rust-overlay }:
    let
      system = "x86_64-linux";
      pkgs = import nixpkgs { inherit system; overlays = [ rust-overlay.overlays.default ]; };
      graph = import ./nix/ci/graph.nix { inherit pkgs; root = ./.; };
    in {
      checks.${system} = graph.checks;
      packages.${system} = { inherit (pkgs) nix-eval-jobs nix-fast-build attic-client; };
      inherit (graph) ciGraph ciPlan;
    };
}
