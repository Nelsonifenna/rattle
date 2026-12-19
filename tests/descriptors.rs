mod support;

use mir::{BinaryOp, Intrinsic, List, Mode, Operand, Place, Rvalue, Statement, SystemCall, Ty};
use support::*;

fn call<'a>(target: u32, name: &'static [u8], operands: &'a [Operand]) -> Statement<'a> {
    Statement::Assign(
        target,
        Rvalue::Intrinsic(Intrinsic::SystemCall(SystemCall::new(name)), List::new(operands)),
    )
}

fn at(pointer: u32) -> Place<'static> {
    Place {
        pointer: l(pointer),
        ty: U32,
        projections: List::empty(),
    }
}

fn offset<'a>(target: u32, operands: &'a [Operand]) -> Statement<'a> {
    Statement::Assign(target, Rvalue::Intrinsic(Intrinsic::Offset, List::new(operands)))
}

fn sum(target: u32, a: Operand, b: Operand) -> Statement<'static> {
    Statement::Assign(target, Rvalue::Binary(BinaryOp::Add(Mode::Wrapping), I64, a, b))
}

#[test]
fn a_pipe_keeps_bytes_until_its_last_writer_closes() {
    let mut case = Case::new("pipe_keeps_bytes");
    let mut main = Fun::new(
        &[],
        U8,
        &[Ty::RawPointer, I64, Ty::RawPointer, U32, U32, Ty::RawPointer, I64, U8],
    );
    main.body.push(&Statement::Assign(
        0,
        Rvalue::Intrinsic(Intrinsic::MapPages, List::new(&[c(U64, 65536)])),
    ));
    main.body.push(&call(1, b"pipe", &[l(0)]));
    main.body.push(&Statement::Assign(3, Rvalue::Load(at(0))));
    main.body.push(&offset(2, &[l(0), c(I64, 4)]));
    main.body.push(&Statement::Assign(4, Rvalue::Load(at(2))));
    main.body.push(&offset(5, &[l(0), c(I64, 64)]));
    main.body.push(&Statement::Store(at(5), c(U32, 0x6c6c_6568)));

    main.body.push(&call(6, b"write", &[l(4), l(5), c(U64, 4)]));
    main.body.push(&call(1, b"dup2", &[l(4), c(U32, 20)]));
    main.body.push(&call(1, b"write", &[c(U32, 20), l(5), c(U64, 4)]));
    main.body.push(&sum(6, l(6), l(1)));
    main.body.push(&call(1, b"read", &[l(3), l(5), c(U64, 5)]));
    main.body.push(&sum(6, l(6), l(1)));
    main.body.push(&call(1, b"read", &[l(3), l(5), c(U64, 5)]));
    main.body.push(&sum(6, l(6), l(1)));
    main.body.push(&call(1, b"read", &[l(3), l(5), c(U64, 5)]));
    main.body.push(&sum(6, l(6), l(1)));
    main.body.push(&call(1, b"close", &[l(4)]));
    main.body.push(&call(1, b"read", &[l(3), l(5), c(U64, 5)]));
    main.body.push(&sum(6, l(6), l(1)));
    main.body.push(&call(1, b"close", &[c(U32, 20)]));
    main.body.push(&call(1, b"read", &[l(3), l(5), c(U64, 5)]));
    main.body.push(&sum(6, l(6), l(1)));
    main.body.push(&call(1, b"close", &[c(U32, 20)]));
    main.body.push(&sum(6, l(6), l(1)));
    main.body.push(&call(1, b"fcntl_dupfd", &[c(U32, 1), c(U32, 0), c(U32, 40)]));
    main.body.push(&sum(6, l(6), l(1)));
    main.body.push(&call(1, b"write", &[c(U32, 40), l(5), c(U64, 4)]));
    main.body.push(&sum(6, l(6), l(1)));
    main.body.push(&Statement::Assign(7, Rvalue::TruncatingCast(I64, U8, l(6))));
    main.body.push(&Statement::Return(l(7)));
    case.add("main", main);
    let outcome = case.run();
    assert_eq!(outcome.stdout, "elll");
    assert_eq!(outcome.status, 4 + 4 + 5 + 3 - 11 - 11 + 0 - 9 + 40 + 4);
}
