mod support;

use mir::{
    BinaryOp, BodyBuf, Declaration, FunctionRef, GenericArg, Generics, Impl, List, Method,
    MethodBuf, Mode, Operand, Rvalue, Statement, Term, Ty,
};
use support::*;

fn add(target: u32, ty: Ty, a: Operand, b: Operand) -> Statement<'static> {
    Statement::Assign(target, Rvalue::Binary(BinaryOp::Add(Mode::Wrapping), ty, a, b))
}

#[test]
fn copies_a_generic_function_for_each_type() {
    let mut case = Case::new("copies_a_generic_function");
    let size = case.id("size");
    let mut inner = Fun::new(&[Ty::Term(0)], U64, &[U64]);
    inner.generics = 1;
    inner.body.push(&Statement::Assign(1, Rvalue::SizeOf(Ty::Term(0))));
    inner.body.push(&Statement::Return(l(1)));
    case.add("size", inner);

    let mut main = Fun::new(&[], U8, &[U64, U64, U8]);
    let small = main.terms.push(&Term::Type(U8));
    let large = main.terms.push(&Term::Type(U64));
    let row = main.terms.push(&Term::FixedArray(U16, 5));
    main.vars.push(Ty::Term(row));
    main.body.push(&Statement::Call(
        0,
        FunctionRef::Function(size, List::new(&[GenericArg::Known(small)])),
        List::new(&[c(U8, 1)]),
    ));
    main.body.push(&Statement::Call(
        1,
        FunctionRef::Function(size, List::new(&[GenericArg::Known(large)])),
        List::new(&[c(U64, 1)]),
    ));
    main.body.push(&add(0, U64, l(0), l(1)));
    main.body.push(&Statement::Assign(
        3,
        Rvalue::Intrinsic(mir::Intrinsic::Repeat(Ty::Term(row)), List::new(&[c(U16, 3)])),
    ));
    main.body.push(&Statement::Call(
        1,
        FunctionRef::Function(size, List::new(&[GenericArg::Known(row)])),
        List::new(&[l(3)]),
    ));
    main.body.push(&add(0, U64, l(0), l(1)));
    main.body.push(&Statement::Assign(2, Rvalue::TruncatingCast(U64, U8, l(0))));
    main.body.push(&Statement::Return(l(2)));
    case.add("main", main);
    let outcome = case.run();
    assert_eq!(outcome.status, 1 + 8 + 10, "{}", outcome.stderr);
}

fn speakers(case: &mut Case) -> (base::ItemId, base::ItemId, base::ItemId) {
    let speak = case.id("Speak");
    let mut ids = Vec::new();
    for (name, value) in [("quiet", 10u64), ("loud", 32u64)] {
        let function = case.id(&format!("{}_speak", name));
        let mut body = Fun::new(&[U8], U8, &[U8]);
        body.body.push(&add(1, U8, l(0), c(U8, value)));
        body.body.push(&Statement::Return(l(1)));
        case.add(&format!("{}_speak", name), body);
        let mut methods = MethodBuf::new();
        methods.push(&Method {
            function,
            arguments: List::empty(),
        });
        let id = case.declare(
            name,
            &Declaration::Impl(Impl {
                trait_id: speak,
                generics: Generics {
                    parameter_count: 0,
                    terms: List::empty(),
                },
                parts: List::empty(),
                constants: List::empty(),
                methods: methods.as_list(),
            }),
        );
        ids.push(id);
    }
    (speak, ids[0], ids[1])
}

#[test]
fn calls_methods_of_known_and_unknown_witnesses() {
    let mut case = Case::new("calls_methods_of_witnesses");
    let (speak, quiet, loud) = speakers(&mut case);
    let mut main = Fun::new(
        &[],
        U8,
        &[Ty::RawPointer, Ty::RawPointer, U8, U8, Ty::Bool, U8],
    );
    let quiet_term = main.terms.push(&Term::Impl(quiet, List::empty()));
    let loud_term = main.terms.push(&Term::Impl(loud, List::empty()));
    main.body.push(&Statement::Assign(0, Rvalue::TablePointer(quiet_term)));
    main.body.push(&Statement::Assign(1, Rvalue::TablePointer(loud_term)));
    main.body.push(&Statement::Call(
        2,
        FunctionRef::Method(GenericArg::FromTable(l(0)), speak, 0, List::empty()),
        List::new(&[c(U8, 1)]),
    ));
    main.body.push(&Statement::Call(
        3,
        FunctionRef::Method(GenericArg::FromTable(l(1)), speak, 0, List::empty()),
        List::new(&[c(U8, 2)]),
    ));
    main.body.push(&add(2, U8, l(2), l(3)));
    main.body.push(&Statement::Call(
        3,
        FunctionRef::Method(GenericArg::Known(loud_term), speak, 0, List::empty()),
        List::new(&[c(U8, 4)]),
    ));
    main.body.push(&add(2, U8, l(2), l(3)));
    main.body.push(&Statement::Assign(
        4,
        Rvalue::IsSame(GenericArg::FromTable(l(0)), GenericArg::Known(quiet_term)),
    ));
    main.body.push(&Statement::Assign(5, Rvalue::Cast(Ty::Bool, U8, l(4))));
    main.body.push(&add(2, U8, l(2), l(5)));
    main.body.push(&Statement::Assign(
        4,
        Rvalue::IsSame(GenericArg::FromTable(l(0)), GenericArg::FromTable(l(1))),
    ));
    main.body.push(&Statement::Assign(5, Rvalue::Cast(Ty::Bool, U8, l(4))));
    main.body.push(&add(2, U8, l(2), l(5)));
    main.body.push(&Statement::Return(l(2)));
    case.add("main", main);
    let outcome = case.run();
    assert_eq!(outcome.status, 11 + 34 + 36 + 1, "{}\n{}", outcome.stderr, outcome.report);
    assert!(outcome.report.contains("witnesses: 2"), "{}", outcome.report);
    assert!(outcome.report.contains("passes: 2"), "{}", outcome.report);
}

#[test]
fn opens_a_witness() {
    let mut case = Case::new("opens_a_witness");
    let (speak, quiet, loud) = speakers(&mut case);
    let choose = case.id("choose");
    let mut inner = Fun::new(&[Ty::RawPointer], U8, &[U8]);
    let mut opened = BodyBuf::new();
    opened.push(&Statement::Call(
        1,
        FunctionRef::Method(GenericArg::Known(0), speak, 0, List::empty()),
        List::new(&[c(U8, 100)]),
    ));
    opened.push(&Statement::Assign(2, Rvalue::Operand(l(1))));
    opened.push(&Statement::Return(l(2)));
    inner
        .body
        .push_witness(l(0), speak, &List::empty(), &List::new(&[U8]), &mut opened);
    inner.body.push(&Statement::Return(c(U8, 0)));
    case.add("choose", inner);

    let mut main = Fun::new(&[], U8, &[Ty::RawPointer, U8, U8]);
    let quiet_term = main.terms.push(&Term::Impl(quiet, List::empty()));
    let loud_term = main.terms.push(&Term::Impl(loud, List::empty()));
    main.body.push(&Statement::Assign(0, Rvalue::TablePointer(loud_term)));
    main.body.push(&Statement::Call(
        1,
        FunctionRef::Function(choose, List::empty()),
        List::new(&[l(0)]),
    ));
    main.body.push(&Statement::Assign(0, Rvalue::TablePointer(quiet_term)));
    main.body.push(&Statement::Call(
        2,
        FunctionRef::Function(choose, List::empty()),
        List::new(&[l(0)]),
    ));
    main.body.push(&Statement::Assign(
        1,
        Rvalue::Binary(BinaryOp::Sub(Mode::Wrapping), U8, l(1), l(2)),
    ));
    main.body.push(&Statement::Return(l(1)));
    case.add("main", main);
    let outcome = case.run();
    assert_eq!(outcome.status, 22, "{}\n{}", outcome.stderr, outcome.report);
}

#[test]
fn stops_copying_a_function_that_calls_itself_at_a_growing_type() {
    let mut case = Case::new("grows_a_type");
    let grow = case.id("grow");
    let mut inner = Fun::new(&[U64], U64, &[U64, Ty::Bool, U64]);
    inner.generics = 1;
    let deeper = inner.terms.push(&Term::FixedArray(Ty::Term(0), 1)) + 1;
    inner.body.push(&Statement::Assign(2, Rvalue::Binary(BinaryOp::Eq, U64, l(0), c(U64, 0))));
    let mut base = BodyBuf::new();
    base.push(&Statement::Assign(1, Rvalue::SizeOf(Ty::Term(0))));
    base.push(&Statement::Return(l(1)));
    let mut step = BodyBuf::new();
    inner.body.push_cond(l(2), &mut base, &mut step);
    inner.body.push(&Statement::Assign(
        3,
        Rvalue::Binary(BinaryOp::Sub(Mode::Wrapping), U64, l(0), c(U64, 1)),
    ));
    inner.body.push(&Statement::Call(
        1,
        FunctionRef::Function(grow, List::new(&[GenericArg::Known(deeper)])),
        List::new(&[l(3)]),
    ));
    inner.body.push(&Statement::Return(l(1)));
    case.add("grow", inner);

    let mut main = Fun::new(&[], U8, &[U64, U64, U8]);
    let small = main.terms.push(&Term::Type(U8));
    let large = main.terms.push(&Term::Type(U16));
    main.body.push(&Statement::Call(
        0,
        FunctionRef::Function(grow, List::new(&[GenericArg::Known(small)])),
        List::new(&[c(U64, 3)]),
    ));
    main.body.push(&Statement::Call(
        1,
        FunctionRef::Function(grow, List::new(&[GenericArg::Known(large)])),
        List::new(&[c(U64, 4)]),
    ));
    main.body.push(&add(0, U64, l(0), l(1)));
    main.body.push(&Statement::Assign(2, Rvalue::TruncatingCast(U64, U8, l(0))));
    main.body.push(&Statement::Return(l(2)));
    case.add("main", main);
    let outcome = case.run();
    assert_eq!(outcome.status, 1 + 2, "{}\n{}", outcome.stderr, outcome.report);
    assert!(outcome.report.contains("calls itself at more types"), "{}", outcome.report);
}
