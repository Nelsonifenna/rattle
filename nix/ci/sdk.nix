{ pkgs }:

let
  fetchSdk = { version, tag, sha256, manifestSha256 }:
    pkgs.stdenvNoCC.mkDerivation {
      pname = "rattle-avm-sdk";
      inherit version;
      src = pkgs.fetchurl {
        url = "https://github.com/gosh-sh/avm-sdk/releases/download/avm-dev-${tag}/avm-sdk-linux-x86_64.tar.gz";
        inherit sha256;
      };
      nativeBuildInputs = [ pkgs.gnutar pkgs.gzip pkgs.coreutils ];
      dontConfigure = true;
      dontBuild = true;
      # Preserve the SDK bytes covered by the upstream manifest.
      dontFixup = true;
      unpackPhase = ''
        mkdir source
        tar -xzf "$src" --strip-components=1 -C source
      '';
      installPhase = ''
        runHook preInstall
        test "$(sha256sum source/SHA256SUMS | cut -d' ' -f1)" = '${manifestSha256}'
        (cd source && sha256sum --quiet --check SHA256SUMS)
        mkdir -p "$out"
        cp -a source/. "$out/"
        runHook postInstall
      '';
    };
in {
  sdk074 = fetchSdk {
    version = "0.7.4";
    tag = "3875e2abc74a-sdk-54ec233286ad";
    sha256 = "07d2b82c9252e67ff20e9438aa147bfd9b2cc3b6e628928a9ac6214a8c543342";
    manifestSha256 = "7c1225e19d394a1129c7a49cf76f6caefa5c6f679e136c19d1ac877dfb64459d";
  };
  sdk077 = fetchSdk {
    version = "0.7.7";
    tag = "7df503c0d9af-sdk-da280e8cb8c6";
    sha256 = "3f82897bcf56c8c97090d4897e97eb14724dd800f81890ac3a907173a4409d37";
    manifestSha256 = "c890867186550d75204867397b347033a115086970f6d960035c6e4883e252ff";
  };
}
