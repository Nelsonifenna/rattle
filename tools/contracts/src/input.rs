use crate::{Inspect, Problem, Result, digest, incomplete, invalid};
use serde_json::{Value, json};
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

pub const BYTE_LIMIT: u64 = 16 * 1024 * 1024;
const MANIFEST_LIMIT: u64 = 256 * 1024;

pub fn read(path: &Path, max: u64) -> Result<Vec<u8>> {
    let io = |e: std::io::Error| incomplete(format!("{}: {e}", path.display()));
    if !fs::symlink_metadata(path).map_err(io)?.is_file() {
        return Err(invalid("Expected a regular file"));
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(io)?
        .take(max + 1)
        .read_to_end(&mut bytes)
        .map_err(io)?;
    if bytes.len() as u64 > max {
        return Err(Problem(
            5,
            "BYTE_LIMIT",
            format!("Input exceeds {max} bytes"),
        ));
    }
    Ok(bytes)
}

pub fn confined(root: &Path, path: &Path) -> Result<PathBuf> {
    let mut file = root.to_path_buf();
    for component in path.components() {
        match component {
            Component::CurDir => continue,
            Component::Normal(name) => file.push(name),
            _ => return Err(invalid("Expected a workspace-relative path")),
        }
        if fs::symlink_metadata(&file)
            .map_err(|e| incomplete(e.to_string()))?
            .is_symlink()
        {
            return Err(invalid("Workspace paths cannot contain links"));
        }
    }
    Ok(file)
}

fn manifest(root: &Path, path: &Path) -> Result<(toml::Table, String)> {
    let bytes = read(&confined(root, path)?, MANIFEST_LIMIT)?;
    let text = std::str::from_utf8(&bytes).map_err(|_| invalid("Expected UTF-8 Cargo.toml"))?;
    let table = toml::from_str(text).map_err(|_| invalid("Invalid Cargo.toml"))?;
    Ok((table, digest(&bytes)))
}

fn list(value: &str) -> Result<Vec<&str>> {
    let entries: Vec<_> = value.split(',').collect();
    if entries.len() > 256
        || entries
            .iter()
            .enumerate()
            .any(|(i, s)| s.is_empty() || s.trim() != *s || entries[..i].contains(s))
    {
        return Err(invalid("Expected 1 to 256 distinct nonempty names"));
    }
    Ok(entries)
}

// Only explicit workspace members are supported. Cargo metadata can fetch dependencies.
pub fn select(args: &Inspect, report: &mut Value) -> Result<PathBuf> {
    let Some(root) = &args.source else {
        return args
            .wasm
            .clone()
            .ok_or_else(|| invalid("Supply --wasm or --readback"));
    };
    let (Some(package), Some(features), Some(methods), Some(output)) =
        (&args.package, &args.features, &args.methods, &args.wasm)
    else {
        return Err(invalid(
            "--source requires --package, --features, --methods and --wasm",
        ));
    };
    if output.to_str().is_none() {
        return Err(invalid("Expected a UTF-8 output path"));
    }
    let features = if features == "none" {
        vec![]
    } else {
        list(features)?
    };
    let methods = list(methods)?;
    let (workspace, root_hash) = manifest(root, Path::new("Cargo.toml"))?;
    let mut candidates = Vec::new();
    if let Some(members) = workspace.get("workspace").and_then(|w| w.get("members")) {
        let members = members
            .as_array()
            .ok_or_else(|| invalid("Expected workspace members"))?;
        if members.len() > 64 {
            return Err(Problem(5, "MEMBER_LIMIT", "More than 64 members".into()));
        }
        for item in members {
            let dir = item
                .as_str()
                .ok_or_else(|| invalid("Expected a member directory"))?;
            if dir.contains(['*', '?', '[']) {
                return Err(invalid("Select an explicit workspace without member globs"));
            }
            candidates.push(Path::new(dir).join("Cargo.toml"));
        }
    }
    let package_name = |table: &toml::Table| {
        table
            .get("package")
            .and_then(|p| p.get("name"))
            .and_then(|n| n.as_str())
            == Some(package)
    };
    let mut selected =
        package_name(&workspace).then(|| (PathBuf::from("Cargo.toml"), root_hash.clone()));
    for path in candidates {
        let (table, hash) = manifest(root, &path)?;
        if package_name(&table) {
            if selected.is_some() {
                return Err(invalid("Ambiguous workspace package"));
            }
            selected = Some((path, hash));
        }
    }
    let (path, hash) = selected.ok_or_else(|| invalid("Unknown workspace package"))?;
    report["selection"] = json!({
        "package": package, "features": features, "methods": methods, "output": output,
        "manifest": path, "manifestSha256": hash, "workspaceSha256": root_hash,
    });
    confined(root, output)
}
