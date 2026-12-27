#!/usr/bin/env bash
set -euo pipefail
cd rattle
# shellcheck source=rattle/bootstrap/steps.sh
source bootstrap/steps.sh
export ANTT_CACHE_DIR=$PWD/build/stage1/antt-cache JOBS=3

case "$1" in
  seeded)
    mkdir -p build/stage1
    build_antt
    generate_sources
    bootstrap/mounts/generate.sh
    compile "$RUNNER_TEMP/seed/rattle" build/stage1 compiler/cli/bootstrap
    link "$RUNNER_TEMP/seed/rattle" build/stage1 bootstrap
    test -x build/stage1/bootstrap
    tar -cf ../stage1.tar build/stage1/bootstrap
    ;;
  mir)
    mkdir -p build/stage1
    build_antt
    generate_sources
    bootstrap/mounts/generate.sh
    STOP_AFTER_MIR=1 compile_with_antt build/stage1/bootstrap
    test -s build/stage1/bootstrap.work/src/Whole.antt
    tar --zstd -cf ../mir.tar.zst build/cargo/release/antt build/compiler build/stage1/bootstrap.work
    ;;
  assemble)
    tar --zstd -xf ../mir.tar.zst
    compile_with_antt build/stage1/bootstrap
    test -x build/stage1/bootstrap
    tar -cf ../stage1.tar build/stage1/bootstrap
    ;;
  *) exit 2 ;;
esac
