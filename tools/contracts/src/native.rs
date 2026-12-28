//! Read host artifacts as data. A saved directory is never a source of executable tools.
use crate::{Problem, Result, digest, incomplete, input, project::Files, wire};
use serde_json::{Value, json};
use std::path::Path;
mod avm;
pub(crate) use avm::settlement;
mod near;

pub fn collect(root: &Path, target: &str, files: &mut Files) -> Result<()> {
    let names = match target {
        "near-wasm-v1" => near::paths(),
        "acki-avm-v2" => avm::paths(),
        _ => return Err(incomplete("No native trace for this profile")),
    };
    for name in names {
        let path = input::confined(root, Path::new(&name))?;
        files.insert(
            format!("native/{name}"),
            input::read(&path, input::BYTE_LIMIT)?,
        );
    }
    Ok(())
}
pub fn project(files: &Files, target: &str) -> Result<Value> {
    match target {
        "near-wasm-v1" => near::project(files),
        "acki-avm-v2" => avm::project(files),
        _ => Err(incomplete("Unsupported execution profile")),
    }
}
fn raw<'a>(files: &'a Files, name: &str) -> Result<&'a [u8]> {
    files
        .get(&format!("native/{name}"))
        .map(Vec::as_slice)
        .ok_or_else(|| incomplete(format!("Missing {name}")))
}
fn read(files: &Files, name: &str) -> Result<Value> {
    wire::parse(raw(files, name)?)
}
fn text<'a>(v: &'a Value, k: &str) -> Result<&'a str> {
    v[k].as_str()
        .filter(|s| !s.is_empty())
        .ok_or_else(|| incomplete(format!("Missing {k}")))
}
fn bad(reason: impl Into<String>) -> Problem {
    Problem(4, "NATIVE_CONTRADICTION", reason.into())
}
fn ticket(id: u64) -> Result<&'static str> {
    match id {
        1 => Ok("A"),
        2 => Ok("B"),
        _ => Err(bad("Unknown operation")),
    }
}
fn peer(id: u64) -> Result<&'static str> {
    match id {
        1 => Ok("P"),
        2 => Ok("Q"),
        _ => Err(bad("Unknown peer")),
    }
}
