use crate::compiler::Compiler;
use crate::driver::Output;

pub fn summary(compiler: &Compiler<'_>, output: &Output) -> String {
    let mut text = String::new();
    text.push_str(&format!(
        "wasm bytes: {}\nfunctions: {}\npasses: {}\nwitnesses: {}\ndispatch rows: {}\n",
        output.wasm.len(),
        output.functions,
        output.passes,
        output.witnesses,
        output.keys
    ));
    text.push_str("imports:\n");
    let mut index = 0;
    while index < compiler.carried.imports.len() {
        let import = &compiler.carried.imports[index];
        text.push_str(&format!("  sys.{} ({} arguments)\n", import.name, import.arity));
        index += 1;
    }
    text.push_str(&format!(
        "statements compiled to traps: {}\n",
        compiler.unsupported.len()
    ));
    index = 0;
    while index < compiler.unsupported.len() {
        let entry = &compiler.unsupported[index];
        text.push_str(&format!("  {}: {}\n", entry.function, entry.reason));
        index += 1;
    }
    text
}
