// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use std::fmt;

pub trait Element<'a>: Sized {
    fn copy(&self) -> Self;
}

macro_rules! copy_elements {
    ($($ty:ty),+) => {
        $(impl<'a> $crate::list::Element<'a> for $ty {
            #[inline(always)]
            fn copy(&self) -> Self {
                *self
            }
        })+
    };
}

pub(crate) use copy_elements;

copy_elements!(u32, u128, i64);

pub struct List<'a, T> {
    slice: &'a [T],
}

impl<'a, T> List<'a, T> {
    #[inline]
    pub fn new(slice: &'a [T]) -> Self {
        List { slice }
    }

    #[inline]
    pub fn empty() -> Self {
        List { slice: &[] }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.slice.len()
    }

    #[inline]
    pub(crate) fn as_slice(&self) -> &'a [T] {
        self.slice
    }
}

impl<'a, T: Element<'a>> Iterator for List<'a, T> {
    type Item = T;

    #[inline(always)]
    fn next(&mut self) -> Option<T> {
        let (first, rest) = self.slice.split_first()?;
        self.slice = rest;
        Some(first.copy())
    }
}

impl<'a, T: Element<'a>> Element<'a> for List<'a, T> {
    #[inline]
    fn copy(&self) -> Self {
        List::new(self.slice)
    }
}

impl<'a, T: Element<'a>> Clone for List<'a, T> {
    fn clone(&self) -> Self {
        self.copy()
    }
}

impl<'a, T: Element<'a> + fmt::Debug> fmt::Debug for List<'a, T> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_list().entries(self.slice.iter()).finish()
    }
}
