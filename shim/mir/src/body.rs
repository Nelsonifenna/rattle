// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use crate::buffers::ArmBuf;
use crate::leak;
use crate::list::{Element, List};
use crate::operator::BulkOp;
use crate::rvalue::{FunctionRef, GenericArg, Local, Operand, Place, Rvalue, VectorOp};
use crate::ty::{Term, Ty};
use base::ItemId;
use std::fmt;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AbortKind {
    UserAbort,
    StackOverflow,
    HeapOverflow,
    TypeOverflow,
    TableOverflow,
}

#[derive(Clone, Debug)]
pub struct Arm<'a> {
    pub keys: List<'a, u128>,
    pub body: Body<'a>,
}

#[derive(Clone, Debug)]
pub enum Statement<'a> {
    Assign(Local, Rvalue<'a>),
    Store(Place<'a>, Operand),
    Vector(Local, VectorOp<'a>),
    Bulk(Local, BulkOp, List<'a, Operand>),
    Call(Local, FunctionRef<'a>, List<'a, Operand>),
    ReadConstant(Local, GenericArg, ItemId, u32),
    WithStorage(Local, Ty, Body<'a>),
    WithWitness(Operand, ItemId, List<'a, Term<'a>>, List<'a, Ty>, Body<'a>),
    Cond(Operand, Body<'a>, Body<'a>),
    Switch(Operand, List<'a, Arm<'a>>, Body<'a>),
    Block(Body<'a>),
    Loop(Body<'a>),
    Exit(u32),
    Return(Operand),
    Label(u32),
    Abort(AbortKind),
    Unreachable,
}

impl<'a> Element<'a> for Arm<'a> {
    fn copy(&self) -> Self {
        self.clone()
    }
}

pub struct Body<'a> {
    statements: &'a [Statement<'a>],
}

impl<'a> Body<'a> {
    pub(crate) fn new(statements: &'a [Statement<'a>]) -> Self {
        Body { statements }
    }

    pub(crate) fn as_slice(&self) -> &'a [Statement<'a>] {
        self.statements
    }

    pub fn byte_len(&self) -> usize {
        count(self.statements)
    }

    pub fn empty() -> Self {
        Body { statements: &[] }
    }

    #[inline]
    pub(crate) fn copy(&self) -> Self {
        Body {
            statements: self.statements,
        }
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.statements.is_empty()
    }

    pub fn is_same(&self, other: &Body<'_>) -> bool {
        if self.statements.len() != other.statements.len() {
            return false;
        }
        crate::same(self, other)
    }
}

fn count(statements: &[Statement<'_>]) -> usize {
    let mut total = statements.len();
    for statement in statements {
        match statement {
            Statement::WithStorage(_, _, body)
            | Statement::WithWitness(_, _, _, _, body)
            | Statement::Block(body)
            | Statement::Loop(body) => total += count(body.statements),
            Statement::Cond(_, on_true, on_false) => {
                total += count(on_true.statements) + count(on_false.statements);
            }
            Statement::Switch(_, arms, otherwise) => {
                for arm in arms.as_slice() {
                    total += count(arm.body.statements);
                }
                total += count(otherwise.statements);
            }
            _ => {}
        }
    }
    total
}

impl<'a> Iterator for Body<'a> {
    type Item = Statement<'a>;

    #[inline(always)]
    fn next(&mut self) -> Option<Statement<'a>> {
        let (first, rest) = self.statements.split_first()?;
        self.statements = rest;
        Some(first.clone())
    }
}

impl<'a> Clone for Body<'a> {
    fn clone(&self) -> Self {
        self.copy()
    }
}

pub struct BodyBuf {
    statements: Vec<Statement<'static>>,
}

impl BodyBuf {
    pub fn new() -> Self {
        BodyBuf {
            statements: Vec::new(),
        }
    }

    #[inline(always)]
    pub fn push(&mut self, statement: &Statement<'_>) {
        self.statements.push(leak::statement(statement));
    }

    pub fn push_storage(&mut self, pointer: Local, ty: Ty, body: &mut BodyBuf) {
        self.statements
            .push(Statement::WithStorage(pointer, ty, body.take()));
    }

    pub fn push_witness<'t>(
        &mut self,
        table: Operand,
        id: ItemId,
        terms: &List<'t, Term<'t>>,
        variables: &List<'_, Ty>,
        body: &mut BodyBuf,
    ) {
        self.statements.push(Statement::WithWitness(
            table,
            id,
            leak::mapped(terms, leak::term),
            leak::copies(variables),
            body.take(),
        ));
    }

    pub fn push_cond(&mut self, test: Operand, on_true: &mut BodyBuf, on_false: &mut BodyBuf) {
        self.statements
            .push(Statement::Cond(test, on_true.take(), on_false.take()));
    }

    pub fn push_switch(&mut self, test: Operand, arms: &mut ArmBuf, otherwise: &mut BodyBuf) {
        self.statements
            .push(Statement::Switch(test, arms.take(), otherwise.take()));
    }

    pub fn push_block(&mut self, body: &mut BodyBuf) {
        self.statements.push(Statement::Block(body.take()));
    }

    pub fn push_loop(&mut self, body: &mut BodyBuf) {
        self.statements.push(Statement::Loop(body.take()));
    }

    pub fn append(&mut self, statements: &mut BodyBuf) {
        self.statements.append(&mut statements.statements);
    }

    #[inline]
    pub(crate) fn take(&mut self) -> Body<'static> {
        Body::new(leak::slice(std::mem::take(&mut self.statements)))
    }

    pub fn clear(&mut self) {
        self.statements.clear();
    }

    #[inline]
    pub fn as_body(&self) -> Body<'_> {
        Body::new(&self.statements)
    }
}

impl<'a> fmt::Debug for Body<'a> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_list().entries(self.statements.iter()).finish()
    }
}

impl fmt::Debug for BodyBuf {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        self.as_body().fmt(f)
    }
}
