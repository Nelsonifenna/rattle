// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

mod config;

pub use config::CompilationConfig;

pub const DEFAULT_TYPE_DEPTH: u32 = 128;

pub const HELD_TYPES_PER_LEVEL: u32 = 512;

pub const MAX_TYPE_BYTES: u64 = i64::MAX as u64;
