mod support;

use mir::{
    ArmBuf, BinaryOp, BodyBuf, Entry, FunctionRef, Intrinsic, List, Mode, Place, Projection,
    Rvalue, Statement, Term, Ty,
};
use support::*;

fn field<'a>(ty: Ty, projections: &'a [Projection]) -> Place<'a> {
    Place {
        pointer: l(0),
        ty,
        projections: List::new(projections),
    }
}

fn leave(body: &mut BodyBuf, state: Ty, tag: u64, result: mir::Operand) {
    let mut going = BodyBuf::new();
    going.push(&Statement::Store(field(state, &[Projection::Field(0, 0)]), c(U32, tag)));
    going.push(&Statement::Return(result));
    let mut staying = BodyBuf::new();
    body.push_cond(c(Ty::Bool, 1), &mut going, &mut staying);
}

fn come_back(body: &mut BodyBuf, label: u32) {
    let mut arriving = BodyBuf::new();
    arriving.push(&Statement::Label(label));
    let mut passing = BodyBuf::new();
    body.push_cond(c(Ty::Bool, 0), &mut arriving, &mut passing);
}

#[test]
fn a_coroutine_resumes_inside_a_loop_and_inside_an_arm() {
    let mut case = Case::new("coroutine_resumes");
    let record = case.structure("state", &[U32, U32]);
    let step_id = case.id("step");

    let mut step = Fun::new(&[Ty::RawPointer], U32, &[U32, Ty::Bool, U32, U32]);
    let state = Ty::Term(step.terms.push(&Term::Named(record, List::empty())));
    let counter = [Projection::Field(0, 1)];
    step.body.push(&Statement::Label(0));
    step.body.push(&Statement::Store(field(state, &counter), c(U32, 0)));

    let mut round = BodyBuf::new();
    round.push(&Statement::Assign(1, Rvalue::Load(field(state, &counter))));
    round.push(&Statement::Assign(2, Rvalue::Binary(BinaryOp::Gt, U32, l(1), c(U32, 2))));
    let mut done = BodyBuf::new();
    done.push(&Statement::Exit(1));
    let mut going_on = BodyBuf::new();
    round.push_cond(l(2), &mut done, &mut going_on);
    round.push(&Statement::Assign(
        4,
        Rvalue::Binary(BinaryOp::Add(Mode::Wrapping), U32, l(1), c(U32, 10)),
    ));
    leave(&mut round, state, 1, l(4));
    come_back(&mut round, 1);
    round.push(&Statement::Assign(1, Rvalue::Load(field(state, &counter))));
    round.push(&Statement::Assign(
        1,
        Rvalue::Binary(BinaryOp::Add(Mode::Wrapping), U32, l(1), c(U32, 1)),
    ));
    round.push(&Statement::Store(field(state, &counter), l(1)));

    let mut arms = ArmBuf::new();
    let mut second = BodyBuf::new();
    leave(&mut second, state, 2, c(U32, 100));
    come_back(&mut second, 2);
    arms.push_arm(List::new(&[2]), &mut second);
    let mut other = BodyBuf::new();
    round.push_switch(l(1), &mut arms, &mut other);

    let mut looped = BodyBuf::new();
    looped.push_loop(&mut round);
    step.body.push_block(&mut looped);
    step.body.push(&Statement::Return(c(U32, 7)));
    case.add_entered(
        "step",
        step,
        Entry::Resume(field(state, &[Projection::Field(0, 0)]), 3, 3),
    );

    let mut main = Fun::new(&[], U8, &[Ty::RawPointer, U32, U32, U8]);
    main.body.push(&Statement::Assign(
        0,
        Rvalue::Intrinsic(Intrinsic::MapPages, List::new(&[c(U64, 65536)])),
    ));
    main.body.push(&Statement::Assign(2, Rvalue::Operand(c(U32, 0))));
    let mut calls = 0;
    while calls < 5 {
        main.body.push(&Statement::Call(
            1,
            FunctionRef::Function(step_id, List::empty()),
            List::new(&[l(0)]),
        ));
        main.body.push(&Statement::Assign(
            2,
            Rvalue::Binary(BinaryOp::Add(Mode::Wrapping), U32, l(2), l(1)),
        ));
        calls += 1;
    }
    main.body.push(&Statement::Assign(3, Rvalue::TruncatingCast(U32, U8, l(2))));
    main.body.push(&Statement::Return(l(3)));
    case.add("main", main);
    assert_eq!(case.status(), 10 + 11 + 100 + 12 + 7);
}

#[test]
fn a_tag_with_no_label_aborts() {
    let mut case = Case::new("coroutine_wrong_tag");
    let record = case.structure("state", &[U32, U32]);
    let step_id = case.id("step");
    let mut step = Fun::new(&[Ty::RawPointer], U32, &[U32]);
    let state = Ty::Term(step.terms.push(&Term::Named(record, List::empty())));
    step.body.push(&Statement::Label(0));
    step.body.push(&Statement::Store(field(state, &[Projection::Field(0, 0)]), c(U32, 5)));
    step.body.push(&Statement::Return(c(U32, 1)));
    case.add_entered(
        "step",
        step,
        Entry::Resume(field(state, &[Projection::Field(0, 0)]), 1, 1),
    );

    let mut main = Fun::new(&[], U8, &[Ty::RawPointer, U32, U8]);
    main.body.push(&Statement::Assign(
        0,
        Rvalue::Intrinsic(Intrinsic::MapPages, List::new(&[c(U64, 65536)])),
    ));
    let mut calls = 0;
    while calls < 2 {
        main.body.push(&Statement::Call(
            1,
            FunctionRef::Function(step_id, List::empty()),
            List::new(&[l(0)]),
        ));
        calls += 1;
    }
    main.body.push(&Statement::Return(c(U8, 3)));
    case.add("main", main);
    assert_eq!(case.status(), 132);
}
