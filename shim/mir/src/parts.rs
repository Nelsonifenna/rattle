// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use crate::constant::{Constant, Constants};

impl<'a> Constant<'a> {
    pub fn parts(&self) -> Parts<'a> {
        Parts {
            first: Some(self.copy()),
            fields: Fields::new(),
        }
    }
}

#[derive(Debug)]
pub struct Parts<'a> {
    first: Option<Constant<'a>>,
    fields: Fields<'a>,
}

impl<'a> Iterator for Parts<'a> {
    type Item = Constant<'a>;

    fn next(&mut self) -> Option<Constant<'a>> {
        let part = match self.first.take() {
            Some(first) => first,
            None => self.fields.take()?,
        };
        match &part {
            Constant::Aggregate(_, _, fields) => self.fields.enter(fields.clone()),
            Constant::Repeat(_, _, element) => self.first = Some(element.get()),
            _ => {}
        }
        Some(part)
    }
}

#[derive(Debug)]
struct Fields<'a> {
    innermost: Constants<'a>,
    outer: Vec<Constants<'a>>,
}

impl<'a> Fields<'a> {
    fn new() -> Self {
        Fields {
            innermost: Constants::empty(),
            outer: Vec::new(),
        }
    }

    fn enter(&mut self, fields: Constants<'a>) {
        let rest = std::mem::replace(&mut self.innermost, fields);
        if rest.len() > 0 {
            self.outer.push(rest);
        }
    }

    fn take(&mut self) -> Option<Constant<'a>> {
        loop {
            if let Some(field) = self.innermost.next() {
                return Some(field);
            }
            self.innermost = self.outer.pop()?;
        }
    }
}
