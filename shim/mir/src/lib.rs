// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

mod body;
mod buffers;
mod constant;
mod item;
mod leak;
mod list;
mod operator;
mod packed;
mod parts;
mod rvalue;
mod ty;

pub use body::{AbortKind, Arm, Body, BodyBuf, Statement};
pub use buffers::{ArmBuf, MethodBuf, OrderBuf, TermBuf, VariantBuf};
pub use constant::{Constant, ConstantBuf, Constants, Repeated};
pub use item::{
    Declaration, Entry, Function, Generics, Impl, ImplConstant, Method, Repr, Static, ThreadLocal,
    TypeDefinition,
};
pub use list::{Element, List};
pub use operator::{
    BinaryOp, BulkOp, Intrinsic, Mode, Ordering, Rounding, SystemCall, UnaryOp, WideOp,
};
pub use packed::{PackedDeclaration, PackedFunction};
pub use parts::Parts;
pub use rvalue::{
    FunctionRef, GenericArg, Local, Mask, Operand, Place, Projection, Rvalue, VectorOp,
};
pub use ty::{Format, IntTy, Term, TermIndex, Ty};

pub(crate) fn same<A: std::fmt::Debug, B: std::fmt::Debug>(one: &A, other: &B) -> bool {
    format!("{one:?}") == format!("{other:?}")
}
