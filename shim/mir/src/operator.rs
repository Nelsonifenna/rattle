// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use crate::ty::Ty;
use std::fmt;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Strict,
    Wrapping,
    Saturating,
    AnyNan,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Rounding {
    TowardZero,
    TowardNegative,
    TowardPositive,
    TiesAway,
    TiesEven,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UnaryOp {
    Neg,
    Not,
    Abs(Mode),
    LeadingZeros,
    TrailingZeros,
    CountOnes,
    SwapBytes,
    ReverseBits,
    IsNan,
    Canonical,
    Sqrt(Mode),
    ToWhole(Mode, Rounding),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BinaryOp {
    Add(Mode),
    Sub(Mode),
    Mul(Mode),
    Div(Mode),
    Rem(Mode),
    Min(Mode),
    Max(Mode),
    Minimum(Mode),
    Maximum(Mode),
    CopySign,
    BitAnd,
    BitOr,
    BitXor,
    BitNand,
    Shl(Mode),
    Shr(Mode),
    RotateLeft,
    RotateRight,
    BitDeposit,
    BitExtract,
    CarrylessMul,
    Eq,
    Ne,
    Lt,
    Le,
    Gt,
    Ge,
    ThreeWay,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WideOp {
    OverflowingAdd,
    OverflowingSub,
    OverflowingMul,
    WideningMul,
    WideningCarrylessMul,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BulkOp {
    CopyBytes,
    CopyNonoverlapping,
    FillBytes,
    CompareBytes,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ordering {
    AcquireRelease,
    SeqCst,
}

#[derive(Clone, Debug)]
pub enum Intrinsic<'a> {
    Wide(WideOp, Ty),
    FunnelShl,
    FunnelShr,
    Select(Ty),
    Repeat(Ty),
    BlackBox(Ty),
    Transmute(Ty, Ty),
    Prefetch,
    SpinLoop,
    Offset,
    Distance,
    Addr,
    WithAddr,
    ExposeProvenance,
    WithExposedProvenance,
    MapPages,
    UnmapPages,
    AtomicLoad(Ordering, Ty),
    AtomicStore(Ordering, Ty),
    Swap(Ordering, Ty),
    CompareExchange(Ordering, Ty),
    Fetch(BinaryOp, Ordering, Ty),
    Fence,
    Spawn,
    Wait,
    Wake,
    SystemCall(SystemCall<'a>),
    RemapPages,
}

#[derive(Clone)]
pub struct SystemCall<'a> {
    name: &'a [u8],
}

impl<'a> SystemCall<'a> {
    pub fn new(name: &'a [u8]) -> Self {
        SystemCall { name }
    }

    pub fn name(&self) -> &'a [u8] {
        self.name
    }
}

impl<'a> fmt::Debug for SystemCall<'a> {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "\"{}\"", self.name.escape_ascii())
    }
}
