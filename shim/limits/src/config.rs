// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use crate::{DEFAULT_TYPE_DEPTH, HELD_TYPES_PER_LEVEL};

#[derive(Clone, Copy)]
pub struct CompilationConfig {
    max_type_depth: u32,
}

impl Default for CompilationConfig {
    fn default() -> Self {
        CompilationConfig::new(DEFAULT_TYPE_DEPTH)
    }
}

impl CompilationConfig {
    pub fn new(max_type_depth: u32) -> Self {
        CompilationConfig { max_type_depth }
    }

    pub fn max_type_depth(self) -> u32 {
        self.max_type_depth
    }

    #[inline]
    pub fn max_held_types(self) -> u32 {
        let levels = self.max_type_depth.max(1);
        levels.saturating_mul(HELD_TYPES_PER_LEVEL)
    }

    pub fn is_same(self, other: Self) -> bool {
        self.max_type_depth == other.max_type_depth
    }
}
