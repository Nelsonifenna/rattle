use super::*;

fn check(name: &str, source: &str) -> Result<()> {
    let mut lines = source.lines();
    let header = format!("name: {name}");
    if lines.next() != Some("---") {
        return Err("missing front matter".into());
    }
    let mut found = false;
    loop {
        match lines.next() {
            Some("---") => break,
            Some(line) => found |= line == header,
            None => return Err("open front matter".into()),
        }
    }
    if !found {
        return Err(format!("expected {header}").into());
    }
    while let Some(line) = lines.next() {
        let Some(lang) = line.strip_prefix("```") else {
            continue;
        };
        let mut code = String::new();
        loop {
            match lines.next() {
                Some("```") => break,
                Some(line) => {
                    code.push_str(line);
                    code.push('\n');
                }
                None => return Err("unclosed example".into()),
            }
        }
        let mut check = match lang.trim() {
            "json" => {
                let mut cmd = Command::new("jq");
                cmd.args(["-es", "length == 1"]);
                cmd
            }
            shell @ ("sh" | "bash") => {
                let mut cmd = Command::new(shell);
                cmd.arg("-n");
                cmd
            }
            _ => continue,
        };
        let mut child = check.stdin(Stdio::piped()).stdout(Stdio::null()).spawn()?;
        let write = child.stdin.take().unwrap().write_all(code.as_bytes());
        if !child.wait()?.success() {
            return Err(format!("invalid {lang} example in {name}").into());
        }
        write?;
    }
    Ok(())
}

pub fn validate() -> Result<()> {
    for dir in fs::read_dir("skills")? {
        let entry = dir?;
        let path = entry.path().join("SKILL.md");
        if path.is_file() {
            println!("Checking {}", path.display());
            check(
                &entry.file_name().to_string_lossy(),
                &fs::read_to_string(path)?,
            )?;
        }
    }
    Ok(())
}

#[test]
fn fenced_examples() {
    let doc = "---\nname: test\n---\n";
    assert!(check("wrong", doc).is_err());
    assert!(check("test", &format!("{doc}```sh\nexit 1\n```")).is_ok());
    assert!(check("test", &format!("{doc}```json\n{{}}")).is_err());
    assert!(check("test", &format!("{doc}```json\n{{}} {{}}\n```")).is_err());
}
