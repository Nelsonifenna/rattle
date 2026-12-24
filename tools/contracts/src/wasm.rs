use crate::{Problem, Result, incomplete};
use serde::Serialize;
use wasmparser::{
    Encoding, ExternalKind, FuncType, Parser, Payload, TypeRef, Validator, WasmFeatures,
};

#[derive(Serialize)]
pub struct Item<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub module: Option<&'a str>,
    pub name: &'a str,
    pub kind: &'static str,
    pub signature: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index: Option<u32>,
}

#[derive(Default, Serialize)]
pub struct Inventory<'a> {
    pub imports: Vec<Item<'a>>,
    pub exports: Vec<Item<'a>>,
    pub memories: Vec<Memory>,
    pub start: Option<u32>,
}

#[derive(Serialize)]
pub struct Memory {
    pub minimum: String,
    pub maximum: Option<String>,
    pub shared: bool,
    pub memory64: bool,
}

impl From<wasmparser::BinaryReaderError> for Problem {
    fn from(error: wasmparser::BinaryReaderError) -> Self {
        incomplete(error.to_string())
    }
}

fn signature(ty: &FuncType) -> Result<String> {
    fn list(values: &[wasmparser::ValType]) -> String {
        values
            .iter()
            .map(ToString::to_string)
            .collect::<Vec<_>>()
            .join(",")
    }
    if ty.params().len() + ty.results().len() > 128 {
        return Err(Problem(
            5,
            "TYPE_LIMIT",
            "Signature exceeds 128 values".into(),
        ));
    }
    Ok(format!("({})->({})", list(ty.params()), list(ty.results())))
}

fn budget(inv: &Inventory, name: &str, module: &str) -> Result<()> {
    if inv.imports.len() + inv.exports.len() >= 4096 || name.len() > 1024 || module.len() > 1024 {
        Err(Problem(
            5,
            "INTERFACE_LIMIT",
            "Too many entries or oversized name".into(),
        ))
    } else {
        Ok(())
    }
}

pub fn inventory(bytes: &[u8]) -> Result<Inventory<'_>> {
    let mut sections = 0;
    for payload in Parser::new(0).parse_all(bytes) {
        let payload = payload?;
        if let Payload::Version {
            encoding: Encoding::Component,
            ..
        } = payload
        {
            return Err(Problem(
                2,
                "UNSUPPORTED_COMPONENT",
                "Expected a core module".into(),
            ));
        }
        if payload.as_section().is_some() {
            sections += 1;
            if sections > 512 {
                return Err(Problem(
                    5,
                    "SECTION_LIMIT",
                    "More than 512 Wasm sections".into(),
                ));
            }
        }
    }
    // Validate bodies, indices and section order before resolving any signature.
    let features = WasmFeatures::default() | WasmFeatures::WIDE_ARITHMETIC;
    let validated = Validator::new_with_features(features).validate_all(bytes)?;
    let types = validated.as_ref();
    let mut inv = Inventory::default();
    for payload in Parser::new(0).parse_all(bytes) {
        match payload? {
            Payload::ImportSection(reader) => {
                for entry in reader.into_imports() {
                    let entry = entry?;
                    budget(&inv, entry.name, entry.module)?;
                    let (kind, signature) = match entry.ty {
                        TypeRef::Func(i) | TypeRef::FuncExact(i) => {
                            let ty = types.core_type_at_in_module(i);
                            ("function", Some(signature(types[ty].unwrap_func())?))
                        }
                        TypeRef::Table(_) => ("table", None),
                        TypeRef::Memory(_) => ("memory", None),
                        TypeRef::Global(_) => ("global", None),
                        TypeRef::Tag(_) => ("tag", None),
                    };
                    inv.imports.push(Item {
                        module: Some(entry.module),
                        name: entry.name,
                        kind,
                        signature,
                        index: None,
                    });
                }
            }
            Payload::ExportSection(reader) => {
                for entry in reader {
                    let entry = entry?;
                    budget(&inv, entry.name, "")?;
                    let (kind, signature) = match entry.kind {
                        ExternalKind::Func | ExternalKind::FuncExact => {
                            let ty = types.core_function_at(entry.index);
                            ("function", Some(signature(types[ty].unwrap_func())?))
                        }
                        ExternalKind::Table => ("table", None),
                        ExternalKind::Memory => ("memory", None),
                        ExternalKind::Global => ("global", None),
                        ExternalKind::Tag => ("tag", None),
                    };
                    inv.exports.push(Item {
                        module: None,
                        name: entry.name,
                        kind,
                        signature,
                        index: Some(entry.index),
                    });
                }
            }
            Payload::StartSection { func, .. } => inv.start = Some(func),
            _ => {}
        }
    }
    if types.memory_count() > 64 {
        return Err(Problem(5, "MEMORY_LIMIT", "More than 64 memories".into()));
    }
    for i in 0..types.memory_count() {
        let mem = types.memory_at(i);
        inv.memories.push(Memory {
            minimum: mem.initial.to_string(),
            maximum: mem.maximum.map(|v| v.to_string()),
            shared: mem.shared,
            memory64: mem.memory64,
        });
    }
    Ok(inv)
}
