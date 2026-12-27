"""Give the same client and proof to each version of a library."""

load("@rattle//bazel:rules.bzl", "rattle_library")

def _caller(name, source, provider):
    rattle_library(
        name = name,
        deps = [provider + ":provider"],
        root = source,
        srcs = [source],
    )

def check_callers():
    for version in ["base", "wider", "narrower"]:
        for caller in ["under50", "keep75", "under100"]:
            _caller(version + "_" + caller, "sources/" + caller + ".rt", "//providers/" + version)

    _caller("changed_caller", "sources/weakened-under100.rt", "//providers/narrower")
    for version in ["strong", "weak"]:
        _caller("max_" + version, "//max:keep.rt", "//max/providers/" + version)
        for caller in ["sum10", "total_of"]:
            _caller(version + "_" + caller, "//sum:" + caller + ".rt", "//sum/providers/" + version)

    # Recheck the original source after removing and restoring the clause.
    _caller("max_restored", "//max:keep.rt", "//max/providers/strong")
