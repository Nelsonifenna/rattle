// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use crate::body::Body;
use crate::constant::Constant;
use crate::list::{copy_elements, Element, List};
use crate::rvalue::{Local, Place};
use crate::ty::{IntTy, Term, TermIndex, Ty};
use base::ItemId;

#[derive(Clone, Debug)]
pub struct Generics<'a> {
    pub parameter_count: u32,
    pub terms: List<'a, Term<'a>>,
}

#[derive(Clone, Debug)]
pub enum Entry<'a> {
    Start,
    Resume(Place<'a>, Local, u32),
}

#[derive(Clone, Debug)]
pub struct Function<'a> {
    pub generics: Generics<'a>,
    pub parameters: List<'a, Ty>,
    pub result: Ty,
    pub variables: List<'a, Ty>,
    pub entry: Entry<'a>,
    pub body: Body<'a>,
}

#[derive(Clone, Debug)]
pub struct Repr<'a> {
    pub orders: List<'a, List<'a, u32>>,
    pub discriminants: List<'a, i64>,
    pub tag: Option<IntTy>,
    pub align: u64,
    pub valid: Option<(u64, u64)>,
}

#[derive(Clone, Debug)]
pub struct TypeDefinition<'a> {
    pub generics: Generics<'a>,
    pub variants: List<'a, List<'a, Ty>>,
    pub repr: Repr<'a>,
    pub hides_niche: bool,
}

#[derive(Clone, Debug)]
pub struct Method<'a> {
    pub function: ItemId,
    pub arguments: List<'a, TermIndex>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ImplConstant {
    InStatic(ItemId),
    Forwarded(TermIndex, ItemId, u32),
    ConstParameter(TermIndex),
}

#[derive(Clone, Debug)]
pub struct Impl<'a> {
    pub trait_id: ItemId,
    pub generics: Generics<'a>,
    pub parts: List<'a, TermIndex>,
    pub constants: List<'a, ImplConstant>,
    pub methods: List<'a, Method<'a>>,
}

#[derive(Clone, Debug)]
pub struct ThreadLocal<'a> {
    pub terms: List<'a, Term<'a>>,
    pub ty: Ty,
}

#[derive(Clone, Debug)]
pub struct Static<'a> {
    pub id: ItemId,
    pub terms: List<'a, Term<'a>>,
    pub ty: Ty,
    pub initial: Constant<'a>,
    pub writable: bool,
}

#[derive(Clone, Debug)]
pub enum Declaration<'a> {
    Type(TypeDefinition<'a>),
    Impl(Impl<'a>),
    ThreadLocal(ThreadLocal<'a>),
    Static(Static<'a>),
}

copy_elements!(ImplConstant);

impl<'a> Element<'a> for Method<'a> {
    fn copy(&self) -> Self {
        self.clone()
    }
}

impl<'a> Repr<'a> {
    pub fn default() -> Self {
        Repr {
            orders: List::empty(),
            discriminants: List::empty(),
            tag: None,
            align: 1,
            valid: None,
        }
    }
}
