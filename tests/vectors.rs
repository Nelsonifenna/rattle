mod support;

use mir::{
    BinaryOp, BodyBuf, BulkOp, Format, List, Mask, Mode, Operand, Rvalue, Statement, Term, Ty,
    VectorOp,
};
use support::*;

const F32: Ty = Ty::Float(Format::Binary32);

struct Types {
    bytes: Ty,
    signed: Ty,
    bools: Ty,
    array: Ty,
}

fn start(name: &str) -> (Case, Fun, Types) {
    let case = Case::new(name);
    let mut main = Fun::new(&[], U8, &[]);
    let types = Types {
        bytes: Ty::Term(main.terms.push(&Term::FixedSimd(U8, 8))),
        signed: Ty::Term(main.terms.push(&Term::FixedSimd(I8, 8))),
        bools: Ty::Term(main.terms.push(&Term::FixedSimd(Ty::Bool, 8))),
        array: Ty::Term(main.terms.push(&Term::FixedArray(U8, 8))),
    };
    (case, main, types)
}

fn finish(mut case: Case, main: Fun, wanted: i32) {
    case.add("main", main);
    let outcome = case.run();
    assert_eq!(outcome.status, wanted, "{}\n{}", outcome.stderr, outcome.report);
}

fn each(target: u32, rvalue: Rvalue<'static>) -> Statement<'static> {
    Statement::Vector(target, VectorOp::EachLane(rvalue))
}

fn wrapping(op: fn(Mode) -> BinaryOp, ty: Ty, a: Operand, b: Operand) -> Rvalue<'static> {
    Rvalue::Binary(op(Mode::Wrapping), ty, a, b)
}

fn sum(target: u32, ty: Ty, vector: u32) -> Statement<'static> {
    Statement::Vector(target, VectorOp::Fold(BinaryOp::Add(Mode::Wrapping), c(ty, 0), l(vector)))
}

fn ramp(body: &mut BodyBuf, indices: u32, values: u32) {
    body.push(&Statement::Vector(indices, VectorOp::LaneIndices));
    body.push(&each(values, wrapping(BinaryOp::Mul, U8, l(indices), c(U8, 3))));
    body.push(&each(values, wrapping(BinaryOp::Add, U8, l(values), c(U8, 1))));
}

#[test]
fn computes_in_each_lane_and_folds() {
    let (case, mut main, types) = start("computes_in_each_lane");
    main.vars = vec![types.bytes, types.bytes, U8];
    ramp(&mut main.body, 0, 1);
    main.body.push(&sum(2, U8, 1));
    main.body.push(&Statement::Return(l(2)));
    finish(case, main, 92);
}

#[test]
fn makes_masks() {
    let (case, mut main, types) = start("makes_masks");
    main.vars = vec![types.bytes, types.bytes, types.signed, U64, U8, I8, U8];
    ramp(&mut main.body, 0, 1);
    main.body.push(&Statement::Vector(
        2,
        VectorOp::AllOnesIf(Rvalue::Binary(BinaryOp::Gt, U8, l(1), c(U8, 10))),
    ));
    main.body.push(&Statement::Vector(3, VectorOp::ToBitmask(l(2))));
    main.body.push(&Statement::Assign(4, Rvalue::TruncatingCast(U64, U8, l(3))));
    main.body.push(&Statement::Vector(
        5,
        VectorOp::Fold(BinaryOp::Add(Mode::Wrapping), c(I8, 0), l(2)),
    ));
    main.body.push(&Statement::Assign(6, Rvalue::TruncatingCast(I8, U8, l(5))));
    main.body.push(&Statement::Assign(4, wrapping(BinaryOp::Sub, U8, l(4), l(6))));
    main.body.push(&Statement::Return(l(4)));
    finish(case, main, (240 - 252i32) & 255);
}

#[test]
fn selects_lanes() {
    let (case, mut main, types) = start("selects_lanes");
    main.vars = vec![types.bytes, types.bytes, types.signed, types.bytes, U8, U8, types.bools];
    ramp(&mut main.body, 0, 1);
    main.body.push(&Statement::Vector(
        2,
        VectorOp::AllOnesIf(Rvalue::Binary(BinaryOp::Gt, U8, l(1), c(U8, 10))),
    ));
    main.body.push(&Statement::Vector(3, VectorOp::Select(Mask::TopBits(l(2)), l(1), c(U8, 0))));
    main.body.push(&sum(4, U8, 3));
    main.body.push(&Statement::Vector(
        3,
        VectorOp::Select(Mask::SetBits(c(U8, 0b101)), l(1), l(0)),
    ));
    main.body.push(&sum(5, U8, 3));
    main.body.push(&Statement::Assign(4, wrapping(BinaryOp::Add, U8, l(4), l(5))));
    main.body.push(&Statement::Vector(
        3,
        VectorOp::Select(Mask::FirstLanes(c(U64, 3)), l(1), l(0)),
    ));
    main.body.push(&sum(5, U8, 3));
    main.body.push(&Statement::Assign(4, wrapping(BinaryOp::Add, U8, l(4), l(5))));
    main.body.push(&Statement::Vector(6, VectorOp::ToBools(Mask::TopBits(l(2)))));
    main.body.push(&Statement::Vector(
        3,
        VectorOp::Select(Mask::TrueLanes(l(6)), l(0), c(U8, 0)),
    ));
    main.body.push(&sum(5, U8, 3));
    main.body.push(&Statement::Assign(4, wrapping(BinaryOp::Add, U8, l(4), l(5))));
    main.body.push(&Statement::Return(l(4)));
    finish(case, main, 70 + 34 + 37 + 22);
}

#[test]
fn moves_lanes_and_arrays() {
    let (case, mut main, types) = start("moves_lanes_and_arrays");
    main.vars = vec![types.bytes, types.bytes, types.array, U8, types.bytes, U8, U64, U8];
    ramp(&mut main.body, 0, 1);
    main.body.push(&Statement::Vector(2, VectorOp::ToArray(l(1))));
    main.body.push(&Statement::Assign(3, Rvalue::Extract(l(2), 0, 5)));
    main.body.push(&Statement::Vector(4, VectorOp::FromArray(l(2))));
    main.body.push(&Statement::Vector(4, VectorOp::SetLane(l(4), c(U64, 2), c(U8, 100))));
    main.body.push(&Statement::Vector(5, VectorOp::GetLane(l(4), c(U64, 2))));
    main.body.push(&Statement::Assign(3, wrapping(BinaryOp::Add, U8, l(3), l(5))));
    main.body.push(&Statement::Assign(6, Rvalue::Operand(c(U64, 7))));
    main.body.push(&Statement::Vector(5, VectorOp::GetLane(l(4), l(6))));
    main.body.push(&Statement::Assign(3, wrapping(BinaryOp::Add, U8, l(3), l(5))));
    main.body.push(&Statement::Vector(5, VectorOp::GetLane(l(4), c(U64, 1))));
    main.body.push(&Statement::Assign(3, wrapping(BinaryOp::Add, U8, l(3), l(5))));
    main.body.push(&Statement::Return(l(3)));
    finish(case, main, 16 + 100 + 22 + 4);
}

#[test]
fn shuffles() {
    let (case, mut main, types) = start("shuffles");
    main.vars = vec![types.bytes, types.bytes, types.bytes, U8, U8, types.bytes];
    ramp(&mut main.body, 0, 1);
    main.body.push(&Statement::Vector(
        2,
        VectorOp::Shuffle(l(1), l(0), List::new(&[0, 8, 1, 9, 15, 7, 3, 12])),
    ));
    main.body.push(&sum(3, U8, 2));
    main.body.push(&each(5, wrapping(BinaryOp::Mul, U8, l(0), c(U8, 2))));
    main.body.push(&Statement::Vector(2, VectorOp::ShuffleBy(l(1), l(0), l(5))));
    main.body.push(&sum(4, U8, 2));
    main.body.push(&Statement::Assign(3, wrapping(BinaryOp::Add, U8, l(3), l(4))));
    main.body.push(&each(5, wrapping(BinaryOp::Mul, U8, l(0), c(U8, 3))));
    main.body.push(&Statement::Vector(2, VectorOp::Swizzle(None, l(1), l(5))));
    main.body.push(&sum(4, U8, 2));
    main.body.push(&Statement::Assign(3, wrapping(BinaryOp::Add, U8, l(3), l(4))));
    main.body.push(&Statement::Vector(2, VectorOp::Swizzle(Some(4), l(1), l(0))));
    main.body.push(&sum(4, U8, 2));
    main.body.push(&Statement::Assign(3, wrapping(BinaryOp::Add, U8, l(3), l(4))));
    main.body.push(&Statement::Return(l(3)));
    finish(case, main, 49 + 52 + 30 + 22);
}

#[test]
fn loads_and_stores_under_a_mask() {
    let (case, mut main, types) = start("loads_under_a_mask");
    main.vars = vec![types.bytes, types.bytes, Ty::RawPointer, Ty::Unit, types.bytes, U8];
    ramp(&mut main.body, 0, 1);
    let mut inner = BodyBuf::new();
    inner.push(&Statement::Bulk(3, BulkOp::FillBytes, List::new(&[l(2), c(U8, 0), c(U64, 8)])));
    inner.push(&Statement::Vector(
        3,
        VectorOp::MaskedStore(Mask::FirstLanes(c(U64, 4)), l(2), l(1)),
    ));
    inner.push(&Statement::Vector(
        4,
        VectorOp::MaskedLoad(Mask::SetBits(c(U8, 0b1010)), l(2), c(U8, 50)),
    ));
    inner.push(&sum(5, U8, 4));
    main.body.push_storage(2, types.array, &mut inner);
    main.body.push(&Statement::Return(l(5)));
    finish(case, main, (4 + 10 + 6 * 50) & 255);
}

#[test]
fn works_on_floats_and_long_lanes() {
    let case = Case::new("works_on_floats_and_long_lanes");
    let mut main = Fun::new(&[], U8, &[]);
    let words = Ty::Term(main.terms.push(&Term::FixedSimd(U32, 4)));
    let floats = Ty::Term(main.terms.push(&Term::FixedSimd(F32, 4)));
    let longs = Ty::Term(main.terms.push(&Term::FixedSimd(U64, 2)));
    let long_masks = Ty::Term(main.terms.push(&Term::FixedSimd(I64, 2)));
    main.vars = vec![words, floats, F32, U8, longs, long_masks, U64, U8, U64];
    main.body.push(&Statement::Vector(0, VectorOp::LaneIndices));
    main.body.push(&each(1, Rvalue::Cast(U32, F32, l(0))));
    main.body.push(&each(
        1,
        wrapping(BinaryOp::Mul, F32, l(1), c(F32, 1.5f32.to_bits() as u64)),
    ));
    main.body.push(&Statement::Vector(
        2,
        VectorOp::Fold(BinaryOp::Add(Mode::Wrapping), c(F32, 0), l(1)),
    ));
    main.body.push(&Statement::Assign(3, Rvalue::SaturatingCast(F32, U8, l(2))));
    main.body.push(&Statement::Vector(4, VectorOp::LaneIndices));
    main.body.push(&each(4, wrapping(BinaryOp::Add, U64, l(4), c(U64, 5 << 40))));
    main.body.push(&Statement::Vector(
        5,
        VectorOp::AllOnesIf(Rvalue::Binary(BinaryOp::Gt, U64, l(4), c(U64, 5 << 40))),
    ));
    main.body.push(&Statement::Vector(6, VectorOp::ToBitmask(l(5))));
    main.body.push(&Statement::Assign(7, Rvalue::TruncatingCast(U64, U8, l(6))));
    main.body.push(&Statement::Assign(3, wrapping(BinaryOp::Add, U8, l(3), l(7))));
    main.body.push(&Statement::Vector(8, VectorOp::GetLane(l(4), c(U64, 1))));
    main.body.push(&Statement::Assign(
        8,
        Rvalue::Binary(BinaryOp::Shr(Mode::Wrapping), U64, l(8), c(U64, 40)),
    ));
    main.body.push(&Statement::Assign(7, Rvalue::TruncatingCast(U64, U8, l(8))));
    main.body.push(&Statement::Assign(3, wrapping(BinaryOp::Add, U8, l(3), l(7))));
    main.body.push(&Statement::Return(l(3)));
    finish(case, main, 9 + 2 + 5);
}

#[test]
fn aligns_a_frame_that_holds_a_wide_vector() {
    let mut case = Case::new("aligns_a_frame");
    let inner_id = case.id("inner");
    let mut inner = Fun::new(&[U8], U8, &[]);
    let wide = Ty::Term(inner.terms.push(&Term::FixedSimd(U8, 64)));
    inner.vars = vec![Ty::RawPointer, U64, U8, U8];
    let mut held = BodyBuf::new();
    held.push(&Statement::Assign(
        2,
        Rvalue::Intrinsic(mir::Intrinsic::Addr, List::new(&[l(1)])),
    ));
    held.push(&Statement::Assign(
        2,
        Rvalue::Binary(BinaryOp::Rem(Mode::Wrapping), U64, l(2), c(U64, 64)),
    ));
    held.push(&Statement::Assign(3, Rvalue::TruncatingCast(U64, U8, l(2))));
    inner.body.push_storage(1, wide, &mut held);
    inner.body.push(&Statement::Assign(4, wrapping(BinaryOp::Add, U8, l(3), l(0))));
    inner.body.push(&Statement::Return(l(4)));
    case.add("inner", inner);

    let mut main = Fun::new(&[], U8, &[]);
    let odd = Ty::Term(main.terms.push(&Term::FixedArray(U8, 24)));
    main.vars = vec![Ty::RawPointer, U8];
    let mut held = BodyBuf::new();
    held.push(&Statement::Call(
        1,
        mir::FunctionRef::Function(inner_id, List::empty()),
        List::new(&[c(U8, 5)]),
    ));
    main.body.push_storage(0, odd, &mut held);
    main.body.push(&Statement::Return(l(1)));
    finish(case, main, 5);
}
