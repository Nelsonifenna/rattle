// Copyright 2026 Open Rattle contributors
// SPDX-License-Identifier: Apache-2.0

//! Regression tests for E291: unreadable module paths (`EACCES`, `ELOOP`), mounts below a module
//! whose header does not parse, and `outside_dependencies` when a symlink disappears.

use antt_elab::interface::Taken;
use antt_elab::project::{PROJECT_FILE, Project};
use antt_elab::session::{Cache, CheckOptions, check_project_below, check_with, resolver_for};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

struct TempDir {
    root: PathBuf,
    chmodded: Vec<PathBuf>,
}

impl TempDir {
    fn new(tag: &str) -> Self {
        static NEXT: AtomicU64 = AtomicU64::new(0);
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let root =
            std::env::temp_dir().join(format!("antt-e291-{tag}-{}-{id}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(&root).expect("create temp root");
        Self {
            root,
            chmodded: Vec::new(),
        }
    }

    fn write(&self, rel: &str, text: &str) -> PathBuf {
        let p = self.root.join(rel);
        if let Some(parent) = p.parent() {
            std::fs::create_dir_all(parent).expect("create parent dirs");
        }
        std::fs::write(&p, text).expect("write file");
        p
    }

    #[cfg(unix)]
    fn close_dir(&mut self, rel: &str) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let p = self.root.join(rel);
        std::fs::create_dir_all(&p).expect("create dir to close");
        std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o000)).expect("chmod 000");
        self.chmodded.push(p.clone());
        p
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            for p in self.chmodded.iter().rev() {
                let _ = std::fs::set_permissions(p, std::fs::Permissions::from_mode(0o755));
            }
        }
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn check_below(
    project: &Project,
    libs: &[usize],
    folder: Option<&Path>,
    interfaces: Taken,
    cache_dir: Option<PathBuf>,
) -> Result<(), String> {
    let project = project.clone();
    let libs = libs.to_vec();
    let folder = folder.map(Path::to_path_buf);
    antt_terms::with_large_stack(move |stack| {
        let mut opts = CheckOptions::on(stack);
        opts.interfaces = interfaces;
        opts.cache = cache_dir.map(|dir| Cache { dir, threads: 0 });
        match check_project_below(&project, &libs, folder.as_deref(), opts) {
            Err(e) => Err(e.to_string()),
            Ok(checked) => {
                if let Some((_, why)) = checked.unlisted {
                    return Err(why);
                }
                for m in &checked.session.modules {
                    if let Some(e) = &m.stopped {
                        return Err(e.words().into_owned());
                    }
                    for d in &m.decls {
                        if let Some(e) = d.errors.first() {
                            return Err(e.words().into_owned());
                        }
                    }
                }
                Ok(())
            }
        }
    })
}

#[cfg(unix)]
fn check_single_file(file: &Path) -> Result<(), String> {
    let file = file.to_path_buf();
    antt_terms::with_large_stack(move |stack| {
        let (name, mut resolve) = resolver_for(&file, stack)?;
        let src = std::fs::read_to_string(&file).map_err(|e| e.to_string())?;
        let c = check_with(&src, &name, &mut *resolve, CheckOptions::on(stack));
        if let Some(e) = c.stopped {
            return Err(e.words().into_owned());
        }
        for d in &c.decls {
            if let Some(e) = d.errors.first() {
                return Err(e.words().into_owned());
            }
        }
        Ok(())
    })
}

#[cfg(unix)]
#[test]
fn closed_folder_refuses_second_file_mount_and_leftover_interface() {
    let mut tmp = TempDir::new("closed");
    tmp.write(
        "app/antt-project.json",
        r#"{ "name": "app", "src": "src" }"#,
    );
    tmp.write("app/src/Lib.antt", "pub mod M\npub mod Ok\n");
    let m_file = tmp.write("app/src/M.antt", "pub data T : Type 0 where\n  t : T\n");
    tmp.write("app/src/M/Lib.antt", "pub data U : Type 0 where\n  u : U\n");
    tmp.write("app/src/Ok/Lib.antt", "");
    let closed_m = tmp.close_dir("app/src/M");
    if std::fs::symlink_metadata(closed_m.join("Lib.antt")).is_ok() {
        eprintln!("INCONCLUSIVE: this user can read {}", closed_m.display());
        return;
    }

    // (a) Second file M/Lib.antt inside closed folder M must not be silently ignored.
    let res = antt_terms::with_large_stack(move |stack| resolver_for(&m_file, stack).map(|_| ()));
    let err = match res {
        Ok(_) => panic!("expected unreadable second file M/Lib.antt to be refused"),
        Err(err) => err,
    };
    assert!(
        err.contains("cannot inspect"),
        "expected 'cannot inspect' for closed M/Lib.antt, got: {err}"
    );

    // (b) A mount over a path inside a closed folder must be refused even when checking a single file.
    tmp.write(
        "dep/antt-project.json",
        r#"{ "name": "dep", "src": "src" }"#,
    );
    tmp.write("dep/src/Lib.antt", "");
    tmp.write(
        "app2/antt-project.json",
        r#"{ "name": "app2", "src": "src", "mounts": { "app2.Closed.Sub": "../dep" } }"#,
    );
    tmp.write("app2/src/Lib.antt", "pub mod Ok\n");
    let ok2 = tmp.write("app2/src/Ok/Lib.antt", "");
    tmp.write("app2/src/Closed/Sub.antt", "");
    tmp.close_dir("app2/src/Closed");
    let err = check_single_file(&ok2).expect_err("expected mount over closed folder to be refused");
    assert!(
        err.contains("cannot inspect"),
        "expected 'cannot inspect' for mount over closed folder, got: {err}"
    );

    // (c) A leftover .iantt beside a closed folder in a mounted dependency must be refused rather
    // than standing for the unreadable module.
    tmp.write(
        "dep3/antt-project.json",
        r#"{ "name": "dep3", "src": "src" }"#,
    );
    tmp.write("dep3/src/Lib.antt", "pub mod Closed\n");
    tmp.write("dep3/src/Closed/Lib.antt", "");
    tmp.write("dep3/src/Closed.iantt", "");
    tmp.close_dir("dep3/src/Closed");
    tmp.write(
        "app3/antt-project.json",
        r#"{ "name": "app3", "src": "src", "mounts": { "dep3": "../dep3" } }"#,
    );
    tmp.write("app3/src/Lib.antt", "");
    let p3 = Project::read(&tmp.root.join("app3").join(PROJECT_FILE)).expect("read app3");
    let err = check_below(
        &p3,
        &[0],
        None,
        Taken::Unlinked,
        Some(tmp.root.join("cache3")),
    )
    .expect_err("expected leftover interface over closed folder to be refused");
    assert!(
        err.contains("cannot inspect"),
        "expected 'cannot inspect' for leftover interface over closed folder, got: {err}"
    );
}

#[cfg(unix)]
#[test]
fn symlink_loop_refuses_mount() {
    use std::os::unix::fs::symlink;
    let tmp = TempDir::new("eloop");
    tmp.write(
        "dep/antt-project.json",
        r#"{ "name": "dep", "src": "src" }"#,
    );
    tmp.write("dep/src/Lib.antt", "");
    tmp.write(
        "app/antt-project.json",
        r#"{ "name": "app", "src": "src", "mounts": { "app.Loop.a.Sub": "../dep" } }"#,
    );
    tmp.write("app/src/Lib.antt", "pub mod Ok\n");
    let ok = tmp.write("app/src/Ok/Lib.antt", "");
    let loop_dir = tmp.root.join("app/src/Loop");
    std::fs::create_dir_all(&loop_dir).expect("create Loop dir");
    symlink("b", loop_dir.join("a")).expect("symlink a -> b");
    symlink("a", loop_dir.join("b")).expect("symlink b -> a");

    let err =
        check_single_file(&ok).expect_err("expected mount through symlink loop to be refused");
    assert!(
        err.contains("cannot inspect"),
        "expected 'cannot inspect' for ELOOP mount, got: {err}"
    );
}

#[test]
fn mount_below_unparseable_header_is_refused() {
    let tmp = TempDir::new("unparseable");
    tmp.write(
        "base/antt-project.json",
        r#"{ "name": "base", "src": "src" }"#,
    );
    tmp.write("base/src/Lib.antt", "pub mod Bad\n");
    tmp.write("base/src/Bad.antt", "pub mod (\n");
    tmp.write(
        "dep/antt-project.json",
        r#"{ "name": "dep", "src": "src" }"#,
    );
    tmp.write("dep/src/Lib.antt", "");
    tmp.write(
        "app/antt-project.json",
        r#"{ "name": "app", "src": "src", "mounts": { "base": "../base", "base.Bad.Sub": "../dep" } }"#,
    );
    tmp.write("app/src/Lib.antt", "");

    let p = Project::read(&tmp.root.join("app").join(PROJECT_FILE)).expect("read app");
    let err = check_below(&p, &[0], None, Taken::No, None)
        .expect_err("expected mount below unparseable header to be refused");
    assert!(
        err.contains("base.Bad"),
        "expected refusal mentioning `base.Bad`, got: {err}"
    );
}

/// A module's header parses and its body does not. A block in it was not seen, so the library that is mounted at its name stood for it.
#[cfg(unix)]
#[test]
fn mount_over_a_block_of_a_module_whose_body_does_not_parse_is_refused() {
    let tmp = TempDir::new("broken-body");
    tmp.write(
        "base/antt-project.json",
        r#"{ "name": "base", "src": "src" }"#,
    );
    tmp.write("base/src/Lib.antt", "pub mod Bad\n");
    tmp.write(
        "dep/antt-project.json",
        r#"{ "name": "dep", "src": "src" }"#,
    );
    tmp.write("dep/src/Lib.antt", "pub data U : Type 0 where\n  u : U\n");
    tmp.write(
        "app/antt-project.json",
        r#"{ "name": "app", "src": "src", "mounts": { "base": "../base", "base.Bad.Sub": "../dep" } }"#,
    );
    tmp.write("app/src/Lib.antt", "pub mod App\n");
    let app = tmp.write(
        "app/src/App.antt",
        "from base.Bad.Sub use U, u\n\ny : U\ny = u\n",
    );
    let block = "pub mod Sub where\n  pub data U : Type 0 where\n";
    let unread = "z : (\n";
    let check = |bad: &str| {
        tmp.write("base/src/Bad.antt", bad);
        check_single_file(&app)
    };
    let said = check(block).expect_err("the block has the mount's name");
    assert!(said.contains("move the mount"), "{said}");
    let said = check(&format!("{block}{unread}")).expect_err("the block is there, unseen");
    assert!(said.contains("never closed"), "it does not say why: {said}");
    let hidden = [
        format!("{block}{unread}"),
        format!("{block}pub mod (\n"),
        format!("{block}z : Type 1\nz = \"\n"),
        format!("pub data Sub : Type 0 where\n{unread}"),
        format!("pub mod «Sub» where\n  pub data U : Type 0 where\n{unread}"),
    ];
    for bad in &hidden {
        let said = check(bad).expect_err(bad);
        let names_it = said.contains("cannot see") && said.contains("`Sub`");
        let its_file = Path::new("base").join("src").join("Bad.antt");
        assert!(
            said.contains(&its_file.display().to_string()),
            "{bad}: {said}"
        );
        assert!(names_it, "{bad}: {said}");
    }
    // So it is where a glob passes the names on, and where the block lies in the module above.
    tmp.write("base/src/Bad/In.antt", &hidden[0]);
    let said = check("pub mod In\npub from base.Bad.In use *\n").expect_err("passed on");
    assert!(
        said.contains("cannot see whether module `base.Bad.In` ("),
        "{said}"
    );
    std::fs::remove_dir_all(tmp.root.join("base/src/Bad")).expect("removed");
    std::fs::remove_file(tmp.root.join("base/src/Bad.antt")).expect("removed");
    let nested = "pub mod Bad where\n  pub mod Sub where\n    pub data U : Type 0 where\n";
    tmp.write("base/src/Lib.antt", &format!("{nested}{unread}"));
    let said = check_single_file(&app).expect_err("a block in a block");
    assert!(
        said.contains("cannot see whether module `base` ("),
        "{said}"
    );
    tmp.write("base/src/Lib.antt", "pub mod Bad\n");
    // Nothing in these texts can have that name: it isn't there, or only as a part of longer names.
    let part = format!("-- Subset, aSub, Sub_1, Sub'\n{unread}");
    for bad in [unread, &part] {
        assert_eq!(check(bad), Ok(()), "{bad}");
    }
    // (it may stand there as a whole one, and a comment isn't told apart)
    for bad in ["-- Sub\n", "z = Bad.Sub\n", "z = 1Sub\n"] {
        check(&format!("{bad}{unread}")).expect_err(bad);
    }
}

#[cfg(unix)]
#[test]
fn outside_dependencies_ignores_vanished_links() {
    use std::os::unix::fs::symlink;
    let tmp = TempDir::new("outside");
    tmp.write(
        "low/antt-project.json",
        r#"{ "name": "low", "src": "src" }"#,
    );
    tmp.write("low/src/Lib.antt", "");
    tmp.write(
        "app/in/antt-project.json",
        r#"{ "name": "inside", "src": "src" }"#,
    );
    tmp.write("app/in/src/Lib.antt", "");
    tmp.write(
        "app/antt-project.json",
        r#"{ "name": "app", "src": "src", "mounts": { "low": "../low", "inside": "../back" } }"#,
    );
    tmp.write("app/src/Lib.antt", "");
    let back = tmp.root.join("back");
    symlink("app/in", &back).expect("symlink back -> app/in");
    let alias = tmp.root.join("alias");
    symlink("app", &alias).expect("symlink alias -> app");

    let p = Project::read(&tmp.root.join("app").join(PROJECT_FILE)).expect("read app");
    let low_idx = p.library("low").expect("low");
    let inside_idx = p.library("inside").expect("inside");
    let out = p.outside_dependencies();
    assert!(out.contains(&low_idx), "low should be outside: {out:?}");
    assert!(
        !out.contains(&inside_idx),
        "inside via symlink must not be outside: {out:?}"
    );

    let before = p.dependency_locations().expect("resolve the two libraries");
    assert_eq!(before.checked(&p), Ok(out.clone()));
    let before = p
        .dependency_locations()
        .expect("read before the link moves");
    std::fs::remove_file(&back).expect("remove back symlink");
    let why = before.checked(&p).expect_err("the link disappeared");
    assert!(
        why.contains("back") && why.contains("changed during this check"),
        "{why}"
    );
    let out_after = p.outside_dependencies();
    assert!(
        out_after.contains(&low_idx),
        "low should remain outside: {out_after:?}"
    );
    assert!(
        !out_after.contains(&inside_idx),
        "vanished link must not mark inside as outside: {out_after:?}"
    );

    // Both destinations are external. The library index alone cannot distinguish them.
    tmp.write("other/src/Lib.antt", "");
    symlink("low", &back).expect("external library");
    let before = p.dependency_locations().expect("read before retargeting");
    assert!(p.outside_dependencies().contains(&inside_idx));
    std::fs::remove_file(&back).expect("remove external link");
    symlink("other", &back).expect("different external library");
    assert!(p.outside_dependencies().contains(&inside_idx));
    assert!(before.checked(&p).is_err());
    std::fs::remove_file(&back).expect("remove external link");

    symlink("app/in", &back).expect("restore back symlink");
    let p_alias = Project::read(&alias.join(PROJECT_FILE)).expect("read via alias");
    assert!(p_alias.outside_dependencies().contains(&low_idx));
    let before = p_alias.dependency_locations().expect("resolve the project");
    std::fs::remove_file(&alias).expect("remove alias symlink");
    assert!(before.checked(&p_alias).is_err());
    assert!(
        p_alias.outside_dependencies().is_empty(),
        "vanished project symlink must yield no outside dependencies"
    );
}
