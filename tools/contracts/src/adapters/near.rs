use super::Profile;
use crate::wasm::Inventory;

// Public env import signatures at nearcore b93ea849. A gate is a requirement,
// never evidence that a specific network or runtime has enabled it.
const HOST: &str = include_str!("near.tsv");

pub fn inspect(inv: &Inventory) -> Profile {
    let mut out = Profile {
        unverified: vec![
            "protocol-config",
            "memory-preparation",
            "metering",
            "method-visibility",
        ],
        ..Profile::default()
    };
    for import in &inv.imports {
        let module = import.module.unwrap_or_default();
        let entry = HOST.lines().find_map(|line| {
            let (name, rest) = line.split_once('\t')?;
            (name == import.name)
                .then(|| rest.split_once('\t'))
                .flatten()
        });
        match (module, import.signature.as_deref(), entry) {
            ("env", Some(actual), Some((expected, feature))) if actual == expected => {
                if feature != "-" && !out.required_features.iter().any(|f| f == feature) {
                    out.required_features.push(feature.into());
                }
            }
            ("env", _, Some(_)) => out.reject("HOST_SIGNATURE", import.name),
            _ => out.reject("UNSUPPORTED_IMPORT", format!("{module}.{}", import.name)),
        }
    }
    for export in &inv.exports {
        if export.signature.as_deref() == Some("()->()") && !export.name.starts_with("__") {
            out.entrypoints.push(export.name.into());
        }
    }
    if out.entrypoints.is_empty() {
        out.reject("NO_METHOD_CANDIDATE", "expected a ()->() export");
    }
    out
}
