// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct ItemId {
    hash: u64,
}

const FNV_OFFSET_BASIS: u64 = 0xcbf2_9ce4_8422_2325;

const FNV_PRIME: u64 = 0x100_0000_01b3;

#[inline]
fn hash_byte(hash: u64, byte: u8) -> u64 {
    (hash ^ byte as u64).wrapping_mul(FNV_PRIME)
}

#[inline]
pub fn hash_with(hash: u64, bytes: &[u8]) -> u64 {
    let hash = bytes.iter().fold(hash, |hash, byte| hash_byte(hash, *byte));
    hash_byte(hash, 0xff)
}

impl ItemId {
    pub fn root(crate_name: &str) -> Self {
        Self::from_bits(FNV_OFFSET_BASIS).child(crate_name)
    }

    pub fn child(self, name: &str) -> Self {
        self.child_by_bytes(name.as_bytes())
    }

    pub fn child_by_bytes(self, name: &[u8]) -> Self {
        Self::from_bits(hash_with(self.hash, name))
    }

    pub fn input_bounds() -> Self {
        Self::from_bits(2001)
    }

    pub fn input_bytes() -> Self {
        Self::from_bits(2000)
    }

    pub fn input_pointers() -> Self {
        Self::from_bits(2002)
    }

    #[inline]
    pub fn from_bits(hash: u64) -> Self {
        ItemId { hash }
    }

    #[inline]
    pub fn to_bits(self) -> u64 {
        self.hash
    }
}
