// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0
// Modified by the rattle-wasm authors: an API-compatible stand-in for host-side tests, not upstream's code.

use crate::list::{copy_elements, List};
use crate::operator::{BinaryOp, Intrinsic, Mode, UnaryOp};
use crate::ty::{Format, TermIndex, Ty};
use base::ItemId;

pub type Local = u32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Operand {
    Copy(Local),
    Constant(Ty, u64),
    WideConstant(Ty, u128),
}

impl Operand {
    #[inline]
    pub fn constant(ty: Ty, bits: u128) -> Operand {
        if bits <= u64::MAX as u128 {
            Operand::Constant(ty, bits as u64)
        } else {
            Operand::WideConstant(ty, bits)
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Projection {
    Field(u32, u32),
    Element(Operand),
    Further(Operand),
    Unaligned,
}

#[derive(Clone, Debug)]
pub struct Place<'a> {
    pub pointer: Operand,
    pub ty: Ty,
    pub projections: List<'a, Projection>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GenericArg {
    Known(TermIndex),
    FromTable(Operand),
    TablePart(Operand, u32),
}

#[derive(Clone, Debug)]
pub enum FunctionRef<'a> {
    Function(ItemId, List<'a, GenericArg>),
    Method(GenericArg, ItemId, u32, List<'a, GenericArg>),
    Indirect(Operand),
    IndirectC(Operand),
}

#[derive(Clone, Debug)]
pub enum Rvalue<'a> {
    Operand(Operand),
    Unary(UnaryOp, Ty, Operand),
    Binary(BinaryOp, Ty, Operand, Operand),
    MulAdd(Mode, Ty, Operand, Operand, Operand),
    Cast(Ty, Ty, Operand),
    TruncatingCast(Ty, Ty, Operand),
    SaturatingCast(Ty, Ty, Operand),
    BitCast(Ty, Ty, Operand),
    RoundingCast(Mode, Ty, Ty, Operand),
    ChooseBits(Format, Operand),
    Construct(Ty, u32, List<'a, Operand>),
    Extract(Operand, u32, u32),
    VariantOf(Operand),
    Load(Place<'a>),
    AddressOf(Place<'a>),
    VariantAt(Place<'a>),
    SizeOf(Ty),
    AlignOf(Ty),
    SizeFrom(GenericArg),
    AlignFrom(GenericArg),
    ConstValue(TermIndex),
    IsSame(GenericArg, GenericArg),
    FunctionPointer(FunctionRef<'a>),
    CFunctionPointer(ItemId),
    TablePointer(TermIndex),
    StaticPointer(ItemId),
    ThreadLocalPointer(ItemId),
    Intrinsic(Intrinsic<'a>, List<'a, Operand>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mask {
    TrueLanes(Operand),
    TopBits(Operand),
    SetBits(Operand),
    FirstLanes(Operand),
}

#[derive(Clone, Debug)]
pub enum VectorOp<'a> {
    EachLane(Rvalue<'a>),
    AllOnesIf(Rvalue<'a>),
    LaneIndices,
    Select(Mask, Operand, Operand),
    Fold(BinaryOp, Operand, Operand),
    GetLane(Operand, Operand),
    SetLane(Operand, Operand, Operand),
    Shuffle(Operand, Operand, List<'a, u32>),
    ShuffleBy(Operand, Operand, Operand),
    Swizzle(Option<u32>, Operand, Operand),
    ToBools(Mask),
    ToBitmask(Operand),
    FromArray(Operand),
    ToArray(Operand),
    Reinterpret(Operand),
    MaskedLoad(Mask, Operand, Operand),
    Gather(Mask, Operand, Operand),
    MaskedStore(Mask, Operand, Operand),
    Scatter(Mask, Operand, Operand),
    Sha256Rounds(Operand, Operand),
    Sha256Schedule(Operand),
}

copy_elements!(Operand, Projection, GenericArg);
