{ pkgs, root }:

let
  makeToolchain = version: { extensions ? [ ], targets ? [ ] }:
    (builtins.getAttr version pkgs.rust-bin.stable).minimal.override {
      inherit extensions;
      inherit targets;
    };
in {
  rust199 = makeToolchain "1.99.1" {
    extensions = [ "rustfmt" "clippy" ];
    targets = [ "wasm32-unknown-unknown" ];
  };
  rust198 = makeToolchain "1.98.0" { };
}
