{ pkgs, root, tools, sdk }:

let
  lib = pkgs.lib;
  rustPlatform = pkgs.makeRustPlatform {
    cargo = tools.rust198;
    rustc = tools.rust198;
  };
  standRoot = root + "/tools/contracts/adapters/acki/stand";
  source = lib.fileset.toSource {
    inherit root;
    fileset = lib.fileset.unions [
      (standRoot + "/Cargo.toml")
      (standRoot + "/Cargo.lock")
      (standRoot + "/profile.py")
      (standRoot + "/src")
    ];
  };
in
rustPlatform.buildRustPackage {
  pname = "rattle-avm-stand";
  version = "0.1.0";
  src = source;
  sourceRoot = "source/tools/contracts/adapters/acki/stand";
  cargoRoot = ".";
  cargoLock.lockFile = standRoot + "/Cargo.lock";

  nativeBuildInputs = [ pkgs.pkg-config pkgs.cmake pkgs.perl pkgs.python3 ];
  buildInputs = [ pkgs.openssl pkgs.zlib pkgs.libffi ];

  postPatch = ''
    substituteInPlace Cargo.toml \
      --replace-fail '../host/node/libs/' '${sdk.sdk077}/host/node/libs/'
    substituteInPlace src/main.rs \
      --replace-fail '../../profile' '../profile'
    cp '${sdk.sdk077}/profiles/wasmtime-release-profile.v1' profile
    python3 profile.py profile > src/prices.rs
  '';

  doCheck = false;
  meta = {
    description = "Rattle's pinned AVM host stand";
    mainProgram = "rattle-avm-stand";
    platforms = lib.platforms.linux;
  };
}
