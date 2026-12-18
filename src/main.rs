mod call;
mod casts;
mod classes;
mod compiler;
mod driver;
mod image;
mod intrinsic;
mod numbers;
mod operand;
mod place;
mod program;
mod report;
mod runtime;
mod rvalue;
mod statement;
mod statics;
mod vector;
mod wasm;
mod wide;

use base::ItemId;
use cli::arguments::Arguments;
use cli::disk;
use cli::header::Kind;
use codegen::Unit;
use crate::compiler::{Compiler, Options};
use crate::program::Program;
use mir_library::Foreign;
use std::io::Write;
use std::process::ExitCode;

fn main() -> ExitCode {
    cli::finish(run())
}

fn run() -> Result<(), String> {
    let Ok(given) = std::env::try_args() else {
        return Err(String::from("error: can't read the arguments as UTF-8"));
    };
    let mut words: Vec<String> = Vec::new();
    words.push(String::from("interpret"));
    for word in given.skip(1) {
        words.push(word);
    }
    let arguments = Arguments::parse(&words)?;

    let mut units: Vec<Unit> = Vec::new();
    for path in &arguments.inputs {
        let (_, (unit, _)) = disk::read_with_limits::<(Unit, Foreign)>(
            path,
            Kind::Mir,
            arguments.limits,
        )?;
        units.push(unit);
    }

    let main = ItemId::root(arguments.crate_name).child("main");
    let mut program = Program::new(arguments.limits);
    let mut has_main = false;
    for unit in &units {
        for function in unit.functions() {
            if function.id() == main && can_be_main(&function.item().get()) {
                has_main = true;
            }
            program.add_function(
                function.id(),
                function.name().as_str(),
                function.item().clone(),
            );
        }
        for declaration in unit.declarations() {
            program.add_declaration(
                declaration.id(),
                declaration.name().as_str(),
                declaration.item().clone(),
            );
        }
    }

    if !has_main {
        return Err(format!(
            "error: {}::main is not a function with no parameters that returns a u8",
            arguments.crate_name
        ));
    }

    let mut compiler = Compiler::new(&program, Options::new());
    let output = match compiler.build(main) {
        Ok(output) => output,
        Err(reason) => return Err(format!("error: {}", reason)),
    };
    let text = report::summary(&compiler, &output);
    let _ = std::io::stderr().write_all(text.as_bytes());
    disk::write(arguments.output, &output.wasm)
}

fn can_be_main(function: &mir::Function<'_>) -> bool {
    function.generics.parameter_count == 0
        && function.parameters.len() == 0
        && matches!(function.result, mir::Ty::Int(mir::IntTy::U8))
}
