// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use mir::{Format, IntTy, Ty};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Concrete {
    pub(crate) index: u32,
}

const SCALARS: [Ty; 18] = [
    Ty::Unit,
    Ty::Bool,
    Ty::RawPointer,
    Ty::NonNull,
    Ty::Float(Format::Binary32),
    Ty::Float(Format::Binary64),
    Ty::MaybeNan(Format::Binary32),
    Ty::MaybeNan(Format::Binary64),
    Ty::Int(IntTy::U8),
    Ty::Int(IntTy::I8),
    Ty::Int(IntTy::U16),
    Ty::Int(IntTy::I16),
    Ty::Int(IntTy::U32),
    Ty::Int(IntTy::I32),
    Ty::Int(IntTy::U64),
    Ty::Int(IntTy::I64),
    Ty::Int(IntTy::U128),
    Ty::Int(IntTy::I128),
];

pub(crate) const FIRST_NODE: u32 = 18;

impl Concrete {
    #[inline]
    pub fn scalar(ty: Ty) -> Self {
        let index = match ty {
            Ty::Unit => 0,
            Ty::Bool => 1,
            Ty::RawPointer => 2,
            Ty::NonNull => 3,
            Ty::Float(Format::Binary32) => 4,
            Ty::Float(Format::Binary64) => 5,
            Ty::MaybeNan(Format::Binary32) => 6,
            Ty::MaybeNan(Format::Binary64) => 7,
            Ty::Int(IntTy::U8) => 8,
            Ty::Int(IntTy::I8) => 9,
            Ty::Int(IntTy::U16) => 10,
            Ty::Int(IntTy::I16) => 11,
            Ty::Int(IntTy::U32) => 12,
            Ty::Int(IntTy::I32) => 13,
            Ty::Int(IntTy::U64) | Ty::Usize => 14,
            Ty::Int(IntTy::I64) | Ty::Isize => 15,
            Ty::Int(IntTy::U128) => 16,
            Ty::Int(IntTy::I128) => 17,
            Ty::Term(_) => unreachable!(),
        };
        Concrete { index }
    }

    #[inline]
    pub(crate) fn as_scalar(self) -> Option<Ty> {
        SCALARS.get(self.index as usize).copied()
    }

    #[inline]
    pub(crate) fn is_scalar(self) -> bool {
        self.index < FIRST_NODE
    }
}
