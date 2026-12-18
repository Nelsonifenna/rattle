// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use crate::leak;
use crate::list::List;
use crate::ty::{IntTy, TermIndex, Ty};
use base::ItemId;
use std::fmt;

#[derive(Clone, Debug)]
pub enum Constant<'a> {
    Scalar(Ty, u128),
    Aggregate(Ty, u32, Constants<'a>),
    Function(ItemId, List<'a, TermIndex>),
    Table(TermIndex),
    Static(ItemId, u64),
    Repeat(Ty, u64, Repeated<'a>),
}

impl<'a> Constant<'a> {
    pub(crate) fn copy(&self) -> Self {
        self.clone()
    }
}

#[derive(Clone, Copy)]
pub(crate) enum Source<'a> {
    Counted(&'a [Constant<'a>]),
    Bytes(&'a [u8]),
}

pub struct Constants<'a> {
    source: Source<'a>,
}

impl<'a> Constants<'a> {
    pub(crate) fn counted(constants: &'a [Constant<'a>]) -> Self {
        Constants {
            source: Source::Counted(constants),
        }
    }

    pub(crate) fn source(&self) -> Source<'a> {
        self.source
    }

    pub fn from_bytes(bytes: &'a [u8]) -> Self {
        Constants {
            source: Source::Bytes(bytes),
        }
    }

    pub fn as_bytes(&self) -> Option<&'a [u8]> {
        match self.source {
            Source::Bytes(bytes) => Some(bytes),
            Source::Counted(constants) => {
                if constants.is_empty() {
                    Some(&[])
                } else {
                    None
                }
            }
        }
    }

    pub fn len(&self) -> usize {
        match self.source {
            Source::Bytes(bytes) => bytes.len(),
            Source::Counted(constants) => constants.len(),
        }
    }

    pub fn are_copies(&self) -> bool {
        let mut rest = self.copy();
        let Some(first) = rest.next() else {
            return false;
        };
        if rest.len() == 0 {
            return false;
        }
        rest.all(|later| crate::same(&later, &first))
    }

    pub fn empty() -> Self {
        Constants {
            source: Source::Counted(&[]),
        }
    }

    pub(crate) fn copy(&self) -> Self {
        Constants {
            source: self.source,
        }
    }
}

impl<'a> Iterator for Constants<'a> {
    type Item = Constant<'a>;

    #[inline(always)]
    fn next(&mut self) -> Option<Constant<'a>> {
        match self.source {
            Source::Bytes(bytes) => {
                let (byte, rest) = bytes.split_first()?;
                self.source = Source::Bytes(rest);
                Some(Constant::Scalar(Ty::Int(IntTy::U8), *byte as u128))
            }
            Source::Counted(constants) => {
                let (first, rest) = constants.split_first()?;
                self.source = Source::Counted(rest);
                Some(first.copy())
            }
        }
    }
}

impl<'a> Clone for Constants<'a> {
    fn clone(&self) -> Self {
        self.copy()
    }
}

pub struct Repeated<'a> {
    element: &'a Constant<'a>,
}

impl<'a> Repeated<'a> {
    pub(crate) fn new(element: &'a Constant<'a>) -> Self {
        Repeated { element }
    }

    pub fn get(&self) -> Constant<'a> {
        self.element.copy()
    }

    pub fn copy(&self) -> Self {
        Repeated {
            element: self.element,
        }
    }
}

impl<'a> Clone for Repeated<'a> {
    fn clone(&self) -> Self {
        self.copy()
    }
}

pub struct ConstantBuf {
    constants: Vec<Constant<'static>>,
}

impl ConstantBuf {
    pub fn new() -> Self {
        ConstantBuf {
            constants: Vec::new(),
        }
    }

    #[inline(always)]
    pub fn push(&mut self, constant: &Constant<'_>) {
        self.constants.push(leak::constant(constant));
    }

    pub fn push_aggregate(&mut self, ty: Ty, variant: u32, fields: &mut ConstantBuf) {
        let fields = Constants::counted(leak::slice(std::mem::take(&mut fields.constants)));
        self.constants.push(Constant::Aggregate(ty, variant, fields));
    }

    pub fn push_repeat(&mut self, ty: Ty, count: u64, element: &mut ConstantBuf) {
        assert!(element.is_single());
        let Some(single) = element.constants.pop() else {
            return;
        };
        let repeated = Repeated::new(Box::leak(Box::new(single)));
        self.constants.push(Constant::Repeat(ty, count, repeated));
    }

    pub fn is_single(&self) -> bool {
        self.constants.len() == 1
    }

    pub fn byte_len(&self) -> usize {
        let mut total = 0;
        for constant in &self.constants {
            total += constant.parts().count();
        }
        total
    }

    pub fn append(&mut self, later: &mut ConstantBuf) {
        self.constants.append(&mut later.constants);
    }

    #[inline]
    pub fn as_constants(&self) -> Constants<'_> {
        Constants::counted(&self.constants)
    }
}

impl<'a> fmt::Debug for Constants<'a> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.source {
            Source::Bytes(bytes) => write!(f, "bytes{bytes:?}"),
            Source::Counted(constants) => f.debug_list().entries(constants.iter()).finish(),
        }
    }
}

impl<'a> fmt::Debug for Repeated<'a> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.element.fmt(f)
    }
}

impl fmt::Debug for ConstantBuf {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.as_constants().fmt(f)
    }
}
