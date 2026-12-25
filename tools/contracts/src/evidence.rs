//! Offline evidence bundle integrity. The index digest is returned separately.
use crate::{Problem, Result};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, path::Path};

const LIMIT: u64 = 64 * 1024 * 1024;
fn bad(code: &'static str, detail: impl Into<String>) -> Problem {
    Problem(5, code, detail.into())
}
fn sha(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}
fn path_ok(s: &str) -> bool {
    s.len() <= 240
        && s != "index.json"
        && s.split('/').count() <= 12
        && s.split('/').all(|part| {
            !matches!(part, "" | "." | "..")
                && part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"-_.".contains(&c))
        })
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Index {
    files: Vec<Entry>,
    schema: String,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    path: String,
    sha256: String,
    size: u64,
}
// JCS subset: fixed ASCII keys in UTF-16 order, restricted path alphabet,
// safe unsigned lengths, lowercase digests and no optional members.
fn canonical(i: &Index) -> Vec<u8> {
    serde_json::to_vec(i).expect("index serializes")
}

/// Write payload files beneath a fresh root and return SHA-256 of canonical index.json.
pub fn write_bundle(root: &Path, payloads: &BTreeMap<String, Vec<u8>>) -> Result<String> {
    if fs::symlink_metadata(root).is_ok() {
        return Err(bad("BUNDLE_ROOT_EXISTS", "Bundle root must be fresh"));
    }
    let raw = index_bytes(payloads)?;
    fs::create_dir(root).map_err(|e| bad("BUNDLE_IO", e.to_string()))?;
    for (name, data) in payloads {
        let p = root.join(name);
        if let Some(parent) = p.parent() {
            fs::create_dir_all(parent).map_err(|e| bad("BUNDLE_IO", e.to_string()))?;
        }
        fs::write(p, data).map_err(|e| bad("BUNDLE_IO", e.to_string()))?;
    }
    fs::write(root.join("index.json"), &raw).map_err(|e| bad("BUNDLE_IO", e.to_string()))?;
    Ok(sha(&raw))
}

/// Recreate the same index for a snapshot nested in an offline bundle.
pub(crate) fn index_bytes(payloads: &BTreeMap<String, Vec<u8>>) -> Result<Vec<u8>> {
    if payloads.is_empty() || payloads.len() > 1024 || payloads.contains_key("index.json") {
        return Err(bad(
            "INVALID_BUNDLE",
            "Payloads must be nonempty and exclude index.json",
        ));
    }
    let mut total = 0u64;
    let mut files = Vec::new();
    for (name, data) in payloads {
        if !path_ok(name) {
            return Err(bad("INVALID_BUNDLE", "Invalid path"));
        }
        total = total.saturating_add(data.len() as u64);
        if total > LIMIT {
            return Err(bad("BYTE_LIMIT", "Bundle exceeds evidence limit"));
        }
        files.push(Entry {
            path: name.clone(),
            size: data.len() as u64,
            sha256: sha(data),
        });
    }
    Ok(canonical(&Index {
        schema: "wc/bundle-index/1".into(),
        files,
    }))
}

/// Validate the complete bundle against an independently supplied index digest.
pub fn verify_bundle(root: &Path, expected_digest: &str) -> Result<BTreeMap<String, Vec<u8>>> {
    if expected_digest.len() != 64
        || !expected_digest
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return Err(bad("INVALID_DIGEST", "Expected lowercase SHA-256"));
    }
    let rm = fs::symlink_metadata(root).map_err(|e| bad("INVALID_BUNDLE", e.to_string()))?;
    if rm.file_type().is_symlink() || !rm.is_dir() {
        return Err(bad(
            "INVALID_BUNDLE",
            "Root must be a directory, not a link",
        ));
    }
    let ip = root.join("index.json");
    let im = fs::symlink_metadata(&ip).map_err(|e| bad("INVALID_BUNDLE", e.to_string()))?;
    if im.file_type().is_symlink() || !im.is_file() || im.len() > 512 * 1024 {
        return Err(bad("INVALID_BUNDLE", "Invalid index file"));
    }
    let raw = fs::read(&ip).map_err(|e| bad("INVALID_BUNDLE", e.to_string()))?;
    if sha(&raw) != expected_digest {
        return Err(bad("INDEX_DIGEST_MISMATCH", "Index digest differs"));
    }
    let index: Index =
        serde_json::from_slice(&raw).map_err(|e| bad("INVALID_INDEX", e.to_string()))?;
    if canonical(&index) != raw
        || index.schema != "wc/bundle-index/1"
        || index.files.is_empty()
        || index.files.len() > 1024
    {
        return Err(bad("INVALID_INDEX", "Noncanonical, empty or unknown index"));
    }
    let mut prior = String::new();
    let mut listed = BTreeMap::new();
    let mut expected_total = 0u64;
    for e in &index.files {
        if !path_ok(&e.path) || e.path <= prior {
            return Err(bad(
                "INVALID_INDEX",
                "Paths must be confined, unique and sorted",
            ));
        }
        prior = e.path.clone();
        expected_total = expected_total.saturating_add(e.size);
        if expected_total > LIMIT {
            return Err(bad("BYTE_LIMIT", "Bundle exceeds evidence limit"));
        }
        listed.insert(e.path.clone(), e);
    }
    // Validate every directory entry and its metadata before opening any payload.
    fn scan(
        dir: &Path,
        root: &Path,
        listed: &BTreeMap<String, &Entry>,
        total: &mut u64,
    ) -> Result<()> {
        for item in fs::read_dir(dir).map_err(|e| bad("BUNDLE_IO", e.to_string()))? {
            let item = item.map_err(|e| bad("BUNDLE_IO", e.to_string()))?;
            let p = item.path();
            let m = fs::symlink_metadata(&p).map_err(|e| bad("BUNDLE_IO", e.to_string()))?;
            if m.file_type().is_symlink() {
                return Err(bad("INVALID_BUNDLE", "Links are forbidden"));
            }
            let rel = p
                .strip_prefix(root)
                .unwrap()
                .to_str()
                .ok_or_else(|| bad("INVALID_BUNDLE", "Non-UTF8 path"))?;
            if m.is_dir() {
                if !path_ok(rel) || !listed.keys().any(|key| key.starts_with(&format!("{rel}/"))) {
                    return Err(bad("INVALID_BUNDLE", "Unexpected directory"));
                }
                scan(&p, root, listed, total)?;
                continue;
            }
            if !m.is_file() {
                return Err(bad("INVALID_BUNDLE", "Special files are forbidden"));
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::MetadataExt;
                if m.nlink() != 1 || m.mode() & 0o111 != 0 {
                    return Err(bad(
                        "INVALID_BUNDLE",
                        "Hardlinks and executable files are forbidden",
                    ));
                }
            }
            if rel == "index.json" {
                continue;
            }
            let ent = listed
                .get(rel)
                .ok_or_else(|| bad("EXTRA_FILE", "Unlisted bundle file"))?;
            if m.len() != ent.size {
                return Err(bad("PAYLOAD_MISMATCH", "Payload size differs"));
            }
            *total = total.saturating_add(m.len());
            if *total > LIMIT {
                return Err(bad("BYTE_LIMIT", "Bundle exceeds evidence limit"));
            }
        }
        Ok(())
    }
    let mut total = 0;
    scan(root, root, &listed, &mut total)?;
    if total != expected_total {
        return Err(bad("INVALID_INDEX", "Payload sum differs"));
    }
    let mut out = BTreeMap::new();
    for (name, e) in listed {
        let data = crate::input::read(&root.join(&name), e.size)
            .map_err(|_| bad("INVALID_BUNDLE", "Payload unavailable"))?;
        if sha(&data) != e.sha256 {
            return Err(bad("PAYLOAD_MISMATCH", "Payload digest differs"));
        }
        out.insert(name, data);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn roundtrip_and_extra_refusal() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path().join("run");
        let mut p = BTreeMap::new();
        p.insert("report.json".into(), b"{}".to_vec());
        let d = write_bundle(&r, &p).ok().unwrap();
        assert_eq!(verify_bundle(&r, &d).ok().unwrap(), p);
        fs::write(r.join("extra"), b"x").unwrap();
        assert!(verify_bundle(&r, &d).is_err());
    }
    #[test]
    fn refuses_bad_digest_and_existing_root() {
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path().join("run");
        fs::create_dir_all(&r).unwrap();
        assert!(write_bundle(&r, &BTreeMap::new()).is_err());
        assert!(verify_bundle(&r, "bad").is_err());
    }
    #[cfg(unix)]
    #[test]
    fn refuses_link() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let r = dir.path().join("run");
        let mut p = BTreeMap::new();
        p.insert("a".into(), b"a".to_vec());
        let d = write_bundle(&r, &p).ok().unwrap();
        symlink("a", r.join("link")).unwrap();
        assert!(verify_bundle(&r, &d).is_err());
    }
}
