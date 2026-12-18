// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use crate::concrete::Concrete;
use crate::error::Error;
use mir::{TermIndex, Ty};

#[derive(Debug)]
pub struct Environment {
    values: Vec<Result<Concrete, Error>>,
}

impl Environment {
    #[inline]
    pub fn lookup(&self, index: TermIndex) -> Result<Concrete, Error> {
        match self.values.get(index as usize) {
            Some(value) => *value,
            None => Err(Error::Malformed),
        }
    }

    #[inline(always)]
    pub fn resolve(&self, ty: Ty) -> Result<Concrete, Error> {
        match ty {
            Ty::Term(index) => self.lookup(index),
            _ => Ok(Concrete::scalar(ty)),
        }
    }

    pub fn all_have_values(&self) -> bool {
        self.values.iter().all(|value| value.is_ok())
    }

    #[inline]
    pub(crate) fn with_capacity(capacity: usize) -> Self {
        Environment {
            values: Vec::with_capacity(capacity),
        }
    }

    #[inline]
    pub fn len(&self) -> u32 {
        self.values.len() as u32
    }

    #[inline]
    pub(crate) fn push(&mut self, value: Result<Concrete, Error>) {
        self.values.push(value);
    }
}
