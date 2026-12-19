mod support;

use mir::{
    AbortKind, ArmBuf, BinaryOp, BodyBuf, FunctionRef, GenericArg, List, Mode, Rvalue, Statement,
    Ty,
};
use support::*;

fn add(target: u32, ty: Ty, a: mir::Operand, b: mir::Operand) -> Statement<'static> {
    Statement::Assign(target, Rvalue::Binary(BinaryOp::Add(Mode::Wrapping), ty, a, b))
}

#[test]
fn loops_until_an_exit() {
    let mut case = Case::new("loops_until_an_exit");
    let mut main = Fun::new(&[], U8, &[U32, U32, Ty::Bool, U8]);
    main.body.push(&Statement::Assign(0, Rvalue::Operand(c(U32, 0))));
    main.body.push(&Statement::Assign(1, Rvalue::Operand(c(U32, 0))));
    let mut inner = BodyBuf::new();
    inner.push(&Statement::Assign(2, Rvalue::Binary(BinaryOp::Gt, U32, l(0), c(U32, 10))));
    let mut leave = BodyBuf::new();
    leave.push(&Statement::Exit(1));
    let mut stay = BodyBuf::new();
    inner.push_cond(l(2), &mut leave, &mut stay);
    inner.push(&add(1, U32, l(1), l(0)));
    inner.push(&add(0, U32, l(0), c(U32, 1)));
    let mut looped = BodyBuf::new();
    looped.push_loop(&mut inner);
    main.body.push_block(&mut looped);
    main.body.push(&Statement::Assign(3, Rvalue::TruncatingCast(U32, U8, l(1))));
    main.body.push(&Statement::Return(l(3)));
    case.add("main", main);
    assert_eq!(case.status(), 55);
}

#[test]
fn continues_a_loop_from_a_nested_block() {
    let mut case = Case::new("continues_a_loop");
    let mut main = Fun::new(&[], U8, &[U32, U32, Ty::Bool, U8, U32]);
    main.body.push(&Statement::Assign(0, Rvalue::Operand(c(U32, 0))));
    main.body.push(&Statement::Assign(1, Rvalue::Operand(c(U32, 0))));
    let mut inner = BodyBuf::new();
    inner.push(&add(0, U32, l(0), c(U32, 1)));
    inner.push(&Statement::Assign(2, Rvalue::Binary(BinaryOp::Gt, U32, l(0), c(U32, 9))));
    let mut leave = BodyBuf::new();
    leave.push(&Statement::Exit(1));
    let mut stay = BodyBuf::new();
    inner.push_cond(l(2), &mut leave, &mut stay);
    inner.push(&Statement::Assign(
        4,
        Rvalue::Binary(BinaryOp::Rem(Mode::Strict), U32, l(0), c(U32, 2)),
    ));
    inner.push(&Statement::Assign(2, Rvalue::Binary(BinaryOp::Eq, U32, l(4), c(U32, 0))));
    let mut skip = BodyBuf::new();
    skip.push(&Statement::Exit(0));
    let mut go_on = BodyBuf::new();
    inner.push_cond(l(2), &mut skip, &mut go_on);
    inner.push(&add(1, U32, l(1), l(0)));
    let mut looped = BodyBuf::new();
    looped.push_loop(&mut inner);
    main.body.push_block(&mut looped);
    main.body.push(&Statement::Assign(3, Rvalue::TruncatingCast(U32, U8, l(1))));
    main.body.push(&Statement::Return(l(3)));
    case.add("main", main);
    assert_eq!(case.status(), 1 + 3 + 5 + 7 + 9);
}

fn switch_case(name: &str, ty: Ty, value: u64, keys: &[(&[u128], u64)], otherwise: u64) -> i32 {
    switch_on(name, ty, c(ty, value), keys, otherwise)
}

fn switch_on(name: &str, ty: Ty, value: mir::Operand, keys: &[(&[u128], u64)], otherwise: u64) -> i32 {
    let mut case = Case::new(name);
    let mut main = Fun::new(&[], U8, &[ty, U8]);
    main.body.push(&Statement::Assign(0, Rvalue::Operand(value)));
    let mut arms = ArmBuf::new();
    for (key, result) in keys {
        let mut body = BodyBuf::new();
        body.push(&Statement::Assign(1, Rvalue::Operand(c(U8, *result))));
        arms.push_arm(List::new(key), &mut body);
    }
    let mut rest = BodyBuf::new();
    rest.push(&Statement::Assign(1, Rvalue::Operand(c(U8, otherwise))));
    main.body.push_switch(l(0), &mut arms, &mut rest);
    main.body.push(&Statement::Return(l(1)));
    case.add("main", main);
    case.status()
}

#[test]
fn switches() {
    let arms: &[(&[u128], u64)] = &[(&[0], 10), (&[1, 2], 20), (&[5], 50)];
    assert_eq!(switch_case("switch_dense_0", U32, 0, arms, 99), 10);
    assert_eq!(switch_case("switch_dense_2", U32, 2, arms, 99), 20);
    assert_eq!(switch_case("switch_dense_5", U32, 5, arms, 99), 50);
    assert_eq!(switch_case("switch_dense_other", U32, 4, arms, 99), 99);
    assert_eq!(switch_case("switch_dense_far", U32, 4000, arms, 99), 99);
    let sparse: &[(&[u128], u64)] = &[(&[1 << 40], 1), (&[7], 2)];
    assert_eq!(switch_case("switch_sparse_hit", U64, 1 << 40, sparse, 3), 1);
    assert_eq!(switch_case("switch_sparse_miss", U64, 8, sparse, 3), 3);
    let signed: &[(&[u128], u64)] = &[(&[0xff], 1), (&[3], 2)];
    assert_eq!(switch_case("switch_i8", I8, 0xff, signed, 3), 1);
    assert_eq!(switch_case("switch_u8", U8, 3, signed, 3), 2);
    let flags: &[(&[u128], u64)] = &[(&[1], 1)];
    assert_eq!(switch_case("switch_bool", Ty::Bool, 1, flags, 0), 1);
    let wide: &[(&[u128], u64)] = &[(&[7], 1), (&[1 << 64, 3 << 100], 2), (&[(1 << 64) | 7], 4), (&[u128::MAX], 5)];
    let long = |value: u128| mir::Operand::WideConstant(U128, value);
    assert_eq!(switch_on("switch_wide_low", U128, long(7), wide, 9), 1);
    assert_eq!(switch_on("switch_wide_high", U128, long(3 << 100), wide, 9), 2);
    assert_eq!(switch_on("switch_wide_both", U128, long((1 << 64) | 7), wide, 9), 4);
    assert_eq!(switch_on("switch_wide_most", U128, long(u128::MAX), wide, 9), 5);
    assert_eq!(switch_on("switch_wide_other", U128, long((2 << 64) | 7), wide, 9), 9);
    assert_eq!(switch_on("switch_wide_small", U128, c(U128, 7), wide, 9), 1);
}

#[test]
fn calls_and_recurses() {
    let mut case = Case::new("calls_and_recurses");
    let factorial = case.id("factorial");
    let mut inner = Fun::new(&[U64], U64, &[Ty::Bool, U64, U64]);
    inner
        .body
        .push(&Statement::Assign(1, Rvalue::Binary(BinaryOp::Le, U64, l(0), c(U64, 1))));
    let mut base = BodyBuf::new();
    base.push(&Statement::Return(c(U64, 1)));
    let mut step = BodyBuf::new();
    inner.body.push_cond(l(1), &mut base, &mut step);
    inner.body.push(&Statement::Assign(
        2,
        Rvalue::Binary(BinaryOp::Sub(Mode::Wrapping), U64, l(0), c(U64, 1)),
    ));
    inner.body.push(&Statement::Call(
        3,
        FunctionRef::Function(factorial, List::empty()),
        List::new(&[l(2)]),
    ));
    inner.body.push(&Statement::Assign(
        2,
        Rvalue::Binary(BinaryOp::Mul(Mode::Wrapping), U64, l(0), l(3)),
    ));
    inner.body.push(&Statement::Return(l(2)));
    case.add("factorial", inner);

    let mut main = Fun::new(&[], U8, &[U64, U8]);
    main.body.push(&Statement::Call(
        0,
        FunctionRef::Function(factorial, List::empty()),
        List::new(&[c(U64, 5)]),
    ));
    main.body.push(&Statement::Assign(1, Rvalue::TruncatingCast(U64, U8, l(0))));
    main.body.push(&Statement::Return(l(1)));
    case.add("main", main);
    assert_eq!(case.status(), 120);
}

#[test]
fn calls_through_a_pointer() {
    let mut case = Case::new("calls_through_a_pointer");
    let double = case.id("double");
    let mut inner = Fun::new(&[U32, Ty::Unit, U32], U32, &[U32]);
    inner.body.push(&add(3, U32, l(0), l(2)));
    inner.body.push(&Statement::Return(l(3)));
    case.add("double", inner);

    let mut main = Fun::new(&[], U8, &[Ty::RawPointer, U32, U8]);
    main.body.push(&Statement::Assign(
        0,
        Rvalue::FunctionPointer(FunctionRef::Function(double, List::empty())),
    ));
    main.body.push(&Statement::Call(
        1,
        FunctionRef::Indirect(l(0)),
        List::new(&[c(U32, 30), c(Ty::Unit, 0), c(U32, 12)]),
    ));
    main.body.push(&Statement::Assign(2, Rvalue::TruncatingCast(U32, U8, l(1))));
    main.body.push(&Statement::Return(l(2)));
    case.add("main", main);
    assert_eq!(case.status(), 42);
}

#[test]
fn aborts_with_the_status_of_a_panic() {
    let mut case = Case::new("aborts");
    let mut main = Fun::new(&[], U8, &[]);
    main.body.push(&Statement::Abort(AbortKind::UserAbort));
    case.add("main", main);
    let outcome = case.run();
    assert_eq!(outcome.status, 132);
    assert!(outcome.stderr.contains("aborted"));
}

fn dives(name: &str, elements: u64) -> Outcome {
    let mut case = Case::new(name);
    let dive = case.id("dive");
    let mut inner = Fun::new(&[U64], U64, &[U64, U64]);
    let block = inner.terms.push(&mir::Term::FixedArray(U64, elements));
    inner.vars.push(Ty::Term(block));
    inner.body.push(&Statement::Assign(
        3,
        Rvalue::Intrinsic(mir::Intrinsic::Repeat(Ty::Term(block)), List::new(&[l(0)])),
    ));
    inner.body.push(&add(1, U64, l(0), c(U64, 1)));
    inner.body.push(&Statement::Call(
        2,
        FunctionRef::Function(dive, List::empty()),
        List::new(&[l(1)]),
    ));
    inner.body.push(&Statement::Assign(1, Rvalue::Extract(l(3), 0, 1)));
    inner.body.push(&add(2, U64, l(2), l(1)));
    inner.body.push(&Statement::Return(l(2)));
    case.add("dive", inner);
    let mut main = Fun::new(&[], U8, &[U64]);
    main.body.push(&Statement::Call(
        0,
        FunctionRef::Function(dive, List::empty()),
        List::new(&[c(U64, 0)]),
    ));
    main.body.push(&Statement::Return(c(U8, 0)));
    case.add("main", main);
    case.run()
}

#[test]
fn overflows_the_stack_with_an_abort() {
    let large = dives("overflows_the_stack_large_frames", 512);
    assert_eq!(large.status, 132, "{}", large.stderr);
    assert!(large.stderr.contains("aborted: stack overflow\n"), "{}", large.stderr);
    let small = dives("overflows_the_stack_small_frames", 2);
    assert_eq!(small.status, 132, "{}", small.stderr);
    assert!(small.stderr.contains("stack overflow"), "{}", small.stderr);
}

#[test]
fn turns_what_is_outside_v0_into_a_trap() {
    let mut case = Case::new("traps_on_vectors");
    let mut main = Fun::new(&[], U8, &[U32]);
    main.body
        .push(&Statement::Vector(0, mir::VectorOp::Sha256Schedule(c(U32, 0))));
    main.body.push(&Statement::Return(c(U8, 0)));
    case.add("main", main);
    let outcome = case.run();
    assert_eq!(outcome.status, 133);
    assert!(outcome.stderr.contains("a SHA-256 schedule on vectors"), "{}", outcome.stderr);
    assert!(outcome.report.contains("main: a SHA-256 schedule on vectors"));
    let _ = GenericArg::Known(0);
}
