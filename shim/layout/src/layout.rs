// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use mir::{Format, IntTy, Ty};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Layout {
    pub(crate) size: u64,
    pub(crate) align: u64,
    pub(crate) niche: Niche,
    pub(crate) inhabited: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Niche {
    pub(crate) offset: u64,
    pub(crate) size: u64,
    pub(crate) first: u64,
    pub(crate) count: u64,
}

pub(crate) const NO_NICHE: Niche = Niche {
    offset: 0,
    size: 0,
    first: 0,
    count: 0,
};

impl Layout {
    pub fn niche_offset(self) -> u64 {
        self.niche.offset
    }

    pub fn niche_size(self) -> u64 {
        self.niche.size
    }

    pub fn niche_start(self) -> u64 {
        self.niche.first
    }

    pub fn niche_count(self) -> u64 {
        self.niche.count
    }

    #[inline]
    pub fn size(self) -> u64 {
        self.size
    }

    #[inline]
    pub fn align(self) -> u64 {
        self.align
    }

    #[inline]
    pub fn is_inhabited(self) -> bool {
        self.inhabited
    }

    #[inline]
    pub(crate) fn scalar(ty: Ty) -> Self {
        match ty {
            Ty::Unit => Layout {
                size: 0,
                align: 1,
                niche: NO_NICHE,
                inhabited: true,
            },
            Ty::Bool => Layout::number(
                1,
                Niche {
                    offset: 0,
                    size: 1,
                    first: 2,
                    count: 254,
                },
            ),
            Ty::RawPointer => Layout::number(
                8,
                Niche {
                    offset: 0,
                    size: 8,
                    first: 0,
                    count: 0,
                },
            ),
            Ty::NonNull => Layout::number(
                8,
                Niche {
                    offset: 0,
                    size: 8,
                    first: 0,
                    count: 1,
                },
            ),
            Ty::Int(int) => Layout::number(int_size(int), NO_NICHE),
            Ty::Float(format) => Layout::number(float_size(format), NO_NICHE),
            Ty::MaybeNan(format) => Layout::number(float_size(format), NO_NICHE),
            Ty::Usize | Ty::Isize => Layout::number(8, NO_NICHE),
            Ty::Term(_) => unreachable!(),
        }
    }

    #[inline]
    fn number(size: u64, niche: Niche) -> Self {
        Layout {
            size,
            align: size,
            niche,
            inhabited: true,
        }
    }
}

#[inline]
pub(crate) fn int_size(int: IntTy) -> u64 {
    match int {
        IntTy::U8 | IntTy::I8 => 1,
        IntTy::U16 | IntTy::I16 => 2,
        IntTy::U32 | IntTy::I32 => 4,
        IntTy::U64 | IntTy::I64 => 8,
        IntTy::U128 | IntTy::I128 => 16,
    }
}

#[inline]
fn float_size(format: Format) -> u64 {
    match format {
        Format::Binary32 => 4,
        Format::Binary64 => 8,
    }
}
