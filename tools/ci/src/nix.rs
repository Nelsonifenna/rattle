use std::collections::BTreeSet;

fn valid_id(id: &str) -> bool {
    !id.is_empty()
        && id.split('-').all(|part| {
            !part.is_empty()
                && part
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        })
}

fn valid_drv_path(path: &str) -> bool {
    let Some(name) = path.strip_prefix("/nix/store/") else {
        return false;
    };
    let Some((hash, name)) = name.split_once('-') else {
        return false;
    };
    hash.len() == 32
        && hash
            .bytes()
            .all(|c| b"0123456789abcdfghijklmnpqrsvwxyz".contains(&c))
        && name.ends_with(".drv")
        && name.len() > 4
        && !name.contains('/')
        && !name
            .bytes()
            .any(|c| c.is_ascii_whitespace() || c.is_ascii_control())
}

/// Turn a validated, complete derivation inventory into execution dispositions.
/// `compare` establishes the scope of a delta. It never grants inherited success.
/// Only `reusable` accepts a result from an authenticated baseline.
pub fn plan(lines: &[String]) -> super::Result<String> {
    if lines.is_empty() {
        return Err("nix-plan requires a non-empty complete inventory".into());
    }

    let mut ids = BTreeSet::new();
    let mut output = String::new();
    for (index, line) in lines.iter().enumerate() {
        let line_number = index + 1;
        let fields: Vec<_> = line.split('\t').collect();
        if fields.len() != 4 {
            return Err(
                format!("line {line_number}: expected exactly four tab-separated fields").into(),
            );
        }
        let [id, current, previous, freshness] = [fields[0], fields[1], fields[2], fields[3]];
        if !valid_id(id) {
            return Err(format!("line {line_number}: invalid obligation id {id:?}").into());
        }
        if !ids.insert(id) {
            return Err(format!("line {line_number}: duplicate obligation id {id:?}").into());
        }
        if !valid_drv_path(current) {
            return Err(
                format!("line {line_number}: invalid current derivation path {current:?}").into(),
            );
        }
        if previous != "-" && !valid_drv_path(previous) {
            return Err(format!(
                "line {line_number}: invalid trusted derivation path {previous:?}"
            )
            .into());
        }
        let disposition = match freshness {
            "fresh" => "execute",
            "reusable" if previous == current => "inherit",
            "compare" if previous == current => "unaffected",
            "reusable" | "compare" => "execute",
            _ => {
                return Err(
                    format!("line {line_number}: unknown freshness value {freshness:?}").into(),
                );
            }
        };
        output.push_str(id);
        output.push('\t');
        output.push_str(disposition);
        output.push('\n');
    }
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "/nix/store/0123456789abcdfghijklmnpqrsvwxyz-check-a.drv";
    const B: &str = "/nix/store/1123456789abcdfghijklmnpqrsvwxyz-check-b.drv";

    fn lines(input: &str) -> Vec<String> {
        input.lines().map(str::to_owned).collect()
    }

    #[test]
    fn inherits_only_an_equal_reusable_derivation() {
        assert_eq!(
            plan(&lines(&format!("unit\t{A}\t{A}\treusable\nchanged\t{B}\t{A}\treusable\nfresh\t{A}\t{A}\tfresh\nnew\t{B}\t-\treusable\n"))).unwrap(),
            "unit\tinherit\nchanged\texecute\nfresh\texecute\nnew\texecute\n"
        );
    }

    #[test]
    fn a_comparison_is_not_evidence() {
        assert_eq!(
            plan(&lines(&format!(
                "docs\t{A}\t{A}\tcompare\nnew\t{B}\t{A}\tcompare\n"
            )))
            .unwrap(),
            "docs\tunaffected\nnew\texecute\n"
        );
    }

    #[test]
    fn rejects_empty_or_incomplete_inventory() {
        assert!(plan(&[]).is_err());
        assert!(plan(&lines(&format!("unit\t{A}\t{A}"))).is_err());
        assert!(plan(&lines(&format!("unit\t{A}\t{A}\treusable\textra"))).is_err());
    }

    #[test]
    fn rejects_invalid_and_duplicate_ids() {
        assert!(plan(&lines(&format!("Upper\t{A}\t-\tfresh"))).is_err());
        assert!(plan(&lines(&format!("unit--test\t{A}\t-\tfresh"))).is_err());
        assert!(plan(&lines(&format!("unit\t{A}\t-\tfresh\nunit\t{B}\t-\tfresh"))).is_err());
    }

    #[test]
    fn rejects_malformed_store_paths() {
        for path in [
            "/tmp/check.drv",
            "/nix/store/short-check.drv",
            "/nix/store/0123456789abcdefghijklmnpqrsvwxyz-check.drv",
            "/nix/store/0123456789abcdfghijklmnpqrsvwxyz-check",
            "/nix/store/0123456789abcdfghijklmnpqrsvwxyz-sub/path.drv",
        ] {
            assert!(
                plan(&lines(&format!("unit\t{path}\t-\tfresh"))).is_err(),
                "{path}"
            );
        }
        assert!(plan(&lines(&format!("unit\t{A}\t/tmp/old.drv\treusable"))).is_err());
    }

    #[test]
    fn rejects_unknown_freshness() {
        assert!(plan(&lines(&format!("unit\t{A}\t{A}\tcached"))).is_err());
        assert!(plan(&lines(&format!("unit\t{A}\t-\t"))).is_err());
    }
}
