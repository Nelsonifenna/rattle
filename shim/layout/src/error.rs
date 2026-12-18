// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use base::ItemId;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    Malformed,
    TooDeep,
    TooLarge,
    BadRepr,
    TooComplex,
    Open,
    Missing(ItemId),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Missing(pub ItemId);
