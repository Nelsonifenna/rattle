# Copyright 2026 Anthropic PBC
# SPDX-License-Identifier: Apache-2.0

load("//bazel:rules.bzl", "CrateInfo")

def _wasm_bodies_impl(ctx):
    crate = ctx.attr.crate[CrateInfo]
    own = [file for file in crate.bodies.to_list() if file.owner == ctx.attr.crate.label]
    return [DefaultInfo(files = depset(own))]

wasm_bodies = rule(
    implementation = _wasm_bodies_impl,
    attrs = {"crate": attr.label(mandatory = True, providers = [CrateInfo])},
)
