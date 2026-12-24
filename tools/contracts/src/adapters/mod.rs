pub mod acki;
pub mod near;

use serde::Serialize;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Profile {
    pub entrypoints: Vec<String>,
    pub conflicts: Vec<Conflict>,
    pub required_features: Vec<String>,
    pub unverified: Vec<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wasm_blake3: Option<String>,
}

#[derive(Serialize)]
pub struct Conflict {
    code: &'static str,
    item: String,
}

impl Profile {
    pub fn reject(&mut self, code: &'static str, item: impl Into<String>) {
        self.conflicts.push(Conflict {
            code,
            item: item.into(),
        });
    }
}
