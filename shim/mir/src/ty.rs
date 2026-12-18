// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use crate::list::{copy_elements, Element, List};
use base::ItemId;

pub type TermIndex = u32;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum IntTy {
    U8,
    U16,
    U32,
    U64,
    U128,
    I8,
    I16,
    I32,
    I64,
    I128,
}

impl IntTy {
    #[inline]
    pub fn width(self) -> u32 {
        match self {
            IntTy::U8 | IntTy::I8 => 8,
            IntTy::U16 | IntTy::I16 => 16,
            IntTy::U32 | IntTy::I32 => 32,
            IntTy::U64 | IntTy::I64 => 64,
            IntTy::U128 | IntTy::I128 => 128,
        }
    }

    #[inline]
    pub fn is_signed(self) -> bool {
        matches!(
            self,
            IntTy::I8 | IntTy::I16 | IntTy::I32 | IntTy::I64 | IntTy::I128
        )
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Format {
    Binary32,
    Binary64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Ty {
    Unit,
    Bool,
    Usize,
    Isize,
    RawPointer,
    NonNull,
    Int(IntTy),
    Float(Format),
    MaybeNan(Format),
    Term(TermIndex),
}

#[derive(Clone, Debug)]
pub enum Term<'a> {
    Type(Ty),
    FixedArray(Ty, u64),
    FixedSimd(Ty, u32),
    MaybeUninit(Ty),
    Named(ItemId, List<'a, TermIndex>),
    Const(u64),
    Array(TermIndex, TermIndex),
    Simd(TermIndex, TermIndex),
    Impl(ItemId, List<'a, TermIndex>),
    Part(TermIndex, u32),
    Apply(TermIndex, List<'a, TermIndex>),
}

copy_elements!(Ty);

impl<'a> Element<'a> for Term<'a> {
    fn copy(&self) -> Self {
        self.clone()
    }
}
