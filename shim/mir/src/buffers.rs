// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use crate::leak;
use crate::{Arm, BodyBuf, List, Method, Term, Ty};

#[derive(Debug)]
pub struct TermBuf {
    terms: Vec<Term<'static>>,
}

impl TermBuf {
    pub fn new() -> Self {
        TermBuf { terms: Vec::new() }
    }

    pub fn push(&mut self, term: &Term<'_>) -> u32 {
        let position = self.terms.len() as u32;
        self.terms.push(leak::term(term));
        position
    }

    pub fn clear(&mut self) {
        self.terms.clear();
    }

    pub fn as_list(&self) -> List<'_, Term<'_>> {
        List::new(&self.terms)
    }
}

#[derive(Debug)]
pub struct ArmBuf {
    arms: Vec<Arm<'static>>,
}

impl ArmBuf {
    pub fn new() -> Self {
        ArmBuf { arms: Vec::new() }
    }

    pub fn push(&mut self, arm: &Arm<'_>) {
        self.arms.push(leak::arm(arm));
    }

    pub fn push_arm(&mut self, keys: List<'_, u128>, body: &mut BodyBuf) {
        self.arms.push(Arm {
            keys: leak::copies(&keys),
            body: body.take(),
        });
    }

    pub(crate) fn take(&mut self) -> List<'static, Arm<'static>> {
        List::new(leak::slice(std::mem::take(&mut self.arms)))
    }

    pub fn clear(&mut self) {
        self.arms.clear();
    }

    pub fn as_list(&self) -> List<'_, Arm<'_>> {
        List::new(&self.arms)
    }
}

#[derive(Debug)]
pub struct MethodBuf {
    methods: Vec<Method<'static>>,
}

impl MethodBuf {
    pub fn new() -> Self {
        MethodBuf {
            methods: Vec::new(),
        }
    }

    pub fn push(&mut self, method: &Method<'_>) {
        self.methods.push(leak::method(method));
    }

    pub fn clear(&mut self) {
        self.methods.clear();
    }

    pub fn as_list(&self) -> List<'_, Method<'_>> {
        List::new(&self.methods)
    }
}

#[derive(Debug)]
pub struct VariantBuf {
    variants: Vec<List<'static, Ty>>,
}

impl VariantBuf {
    pub fn new() -> Self {
        VariantBuf {
            variants: Vec::new(),
        }
    }

    pub fn push(&mut self, fields: &List<'_, Ty>) {
        self.variants.push(leak::copies(fields));
    }

    pub fn clear(&mut self) {
        self.variants.clear();
    }

    pub fn as_list(&self) -> List<'_, List<'_, Ty>> {
        List::new(&self.variants)
    }
}

#[derive(Debug)]
pub struct OrderBuf {
    orders: Vec<List<'static, u32>>,
}

impl OrderBuf {
    pub fn new() -> Self {
        OrderBuf { orders: Vec::new() }
    }

    pub fn push(&mut self, fields: &List<'_, u32>) {
        self.orders.push(leak::copies(fields));
    }

    pub fn as_list(&self) -> List<'_, List<'_, u32>> {
        List::new(&self.orders)
    }
}
