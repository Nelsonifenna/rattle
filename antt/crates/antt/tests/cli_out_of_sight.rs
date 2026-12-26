// SPDX-License-Identifier: Apache-2.0

//! Check how the CLI resolves modules when the file system cannot answer (E291).

#![cfg(unix)]

mod common;

use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::process::Command;

const UNIT: &str = "abbrev pub T : Type 0\nT = Unit {0}\n";
const EMPTY: &str = "abbrev pub T : Type 0\nT = ⊥\n";

struct Room(PathBuf);

impl Room {
    fn new(tag: &str) -> Room {
        let name = format!("antt-out-of-sight-{tag}-{}", common::unique());
        let root = std::env::temp_dir().join(name);
        std::fs::create_dir_all(&root).expect("a folder");
        Room(root)
    }

    fn write(&self, file: &str, text: &str) {
        let at = self.0.join(file);
        std::fs::create_dir_all(at.parent().expect("a folder")).expect("made");
        std::fs::write(at, text).expect("written");
    }

    /// Runs antt with no cache named, but for what reads or writes an interface: that wants one, and gets an empty folder of its own.
    #[track_caller]
    fn is(&self, args: &[&str], code: i32, words: &str) {
        let mut command = Command::new(common::antt_program());
        command.env_remove("ANTT_CACHE_DIR");
        if args.iter().any(|it| it.contains("interface")) {
            let cache = self.0.join(format!("cache-{}", common::unique()));
            command.env("ANTT_CACHE_DIR", cache);
        }
        let out = command
            .args(args)
            .current_dir(&self.0)
            .env("HOME", &self.0)
            .env("XDG_CACHE_HOME", self.0.join("xdg"))
            .output()
            .expect("antt runs");
        let said = String::from_utf8_lossy(&[out.stdout, out.stderr].concat()).into_owned();
        assert!(
            out.status.code() == Some(code) && said.contains(words),
            "{args:?}: {:?}, wanted {code} and {words:?}: {said}",
            out.status.code()
        );
    }

    /// `run` while nobody may look into `folder`.
    fn closed(&self, folder: &str, run: impl FnOnce()) {
        let at = self.0.join(folder);
        let mode = |bits| std::fs::set_permissions(&at, PermissionsExt::from_mode(bits));
        mode(0o000).expect("closed");
        if std::fs::read_dir(&at).is_ok() {
            mode(0o755).expect("opened");
            eprintln!("INCONCLUSIVE: this user can read {}", at.display());
            return;
        }
        let ran = std::panic::catch_unwind(std::panic::AssertUnwindSafe(run));
        mode(0o755).expect("opened");
        ran.unwrap_or_else(|why| std::panic::resume_unwind(why));
    }
}

impl Drop for Room {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn no_library_is_mounted_where_a_text_may_lie_out_of_sight() {
    let room = Room::new("mount");
    room.write("e/antt-project.json", r#"{"name": "e"}"#);
    room.write("e/src/Lib.antt", EMPTY);
    let project = r#"{"name": "l", "mounts": {"l.A.W": "../e"}, "axioms": ["l.Ax.ax"]}"#;
    room.write("l/antt-project.json", project);
    room.write("l/src/Lib.antt", "pub mod A\npub mod Ax\n");
    room.write("l/src/A.antt", "pub mod W\n");
    room.write("l/src/A/W.antt", UNIT);
    let ax = "from l.A.W use T\n\naxiom pub ax : T\n\nboom : ⊥\nboom = ax\n";
    room.write("l/src/Ax.antt", ax);
    let check = ["check", "l/src/Ax.antt"];
    room.is(&check, 1, "where a module lies too");
    room.closed("l/src/A", || {
        room.is(&check, 1, "l/src/A/W:");
    });
    // (with no text there the mount is what the project says, in sight of every reader)
    std::fs::remove_file(room.0.join("l/src/A/W.antt")).expect("a file");
    room.is(&check, 0, "axiom: l.Ax.ax");
}

#[test]
fn no_library_is_mounted_below_a_header_that_does_not_parse() {
    let room = Room::new("torn");
    room.write("e/antt-project.json", r#"{"name": "e"}"#);
    room.write("e/src/Lib.antt", EMPTY);
    room.write("q/antt-project.json", r#"{"name": "q"}"#);
    room.write("q/src/Lib.antt", "pub mod A\n");
    room.write("q/src/A/W.antt", UNIT);
    let project = r#"{"name": "t", "mounts": {"q": "../q", "q.A.W": "../e"}, "axioms": ["t.ax"]}"#;
    room.write("t/antt-project.json", project);
    let boom = "axiom pub ax : q.A.W.T\n\nboom : ⊥\nboom = ax\n";
    room.write("t/src/Lib.antt", boom);
    let check = ["check", "t/src/Lib.antt"];
    room.write("q/src/A.antt", "pub mod W\n");
    room.is(&check, 1, "declares a child too");
    // (a header is read up to the first line that is none, so the `mod` line may go unread)
    for torn in [
        "pub mod W W\n",
        "from M use {\npub mod W\n",
        ")\npub mod W\n",
        "{- \npub mod W\n",
        "pub x : Type 1\nx = Type 0\npub mod W\n",
    ] {
        room.write("q/src/A.antt", torn);
        room.is(&check, 1, "module `q.A`");
    }
    room.write("q/src/A.antt", "pub x : Type 1\nx = Type 0\n");
    room.is(&check, 0, "axiom: t.ax");
}

#[test]
fn no_interface_stands_for_a_text_that_may_lie_out_of_sight() {
    let room = Room::new("interface");
    room.write(
        "i/antt-project.json",
        r#"{"name": "i", "axioms": ["i.ax"]}"#,
    );
    let boom = "pub mod A\n\naxiom pub ax : i.A.W.T\n\nboom : ⊥\nboom = ax\n";
    room.write("i/src/Lib.antt", boom);
    room.write("i/src/A.antt", "pub mod W\n");
    room.write("i/src/A/W/Lib.antt", EMPTY);
    room.is(&["interface", "i/src/A/W", "i/src/A/W.iantt"], 0, "");
    room.write("i/src/A/W/Lib.antt", UNIT);
    let check = ["check", "--interfaces", "i/src/Lib.antt"];
    room.is(&check, 1, "TypeMismatch");
    room.closed("i/src/A/W", || room.is(&check, 2, "i/src/A/W/Lib.antt:"));
}

#[test]
fn a_second_file_that_may_lie_out_of_sight_is_told() {
    let room = Room::new("two-files");
    room.write("w/antt-project.json", r#"{"name": "w"}"#);
    room.write("w/src/Lib.antt", "pub mod M\n");
    room.write("w/src/M.antt", UNIT);
    let check = ["check", "w/src/M.antt"];
    room.is(&check, 0, "");
    room.write("w/src/M/Lib.antt", EMPTY);
    room.is(&check, 2, "it has two files");
    room.closed("w/src/M", || room.is(&check, 2, "w/src/M/Lib.antt:"));
}

/// A caller sees the same mounted type from the file, the nested folder and the project.
#[test]
fn the_same_mount_is_checked_at_every_entry_point() {
    let room = Room::new("entry-points");
    room.write("base/antt-project.json", r#"{"name":"base"}"#);
    room.write("base/src/Lib.antt", "pub mod Bad\n");
    room.write("dep/antt-project.json", r#"{"name":"dep"}"#);
    room.write("dep/src/Lib.antt", "pub data U : Type 0 where\n  u : U\n");
    room.write(
        "app/antt-project.json",
        r#"{"name":"app","mounts":{"base":"../base","base.Bad.Sub":"../dep"}}"#,
    );
    room.write("app/src/Lib.antt", "pub mod Client\n");
    room.write(
        "app/src/Client/Lib.antt",
        "from base.Bad.Sub use U, u\n\npub y : U\ny = u\n",
    );
    let clear = "pub data Other : Type 0 where\n";
    let collision = "pub mod Sub where\n  pub data U : Type 0 where\nz : (\n";
    for target in ["app/src/Client/Lib.antt", "app/src/Client", "app"] {
        for mode in ["empty", "populated", "disabled"] {
            let cache = room.0.join(format!("cache-{}", common::unique()));
            let check = |text, code| {
                room.write("base/src/Bad.antt", text);
                let mut cmd = Command::new(common::antt_program());
                cmd.current_dir(&room.0)
                    .env("ANTT_CACHE_DIR", &cache)
                    .arg("check");
                if mode == "disabled" {
                    cmd.arg("--no-cache");
                }
                let out = cmd.arg(target).output().expect("check a caller");
                let said = String::from_utf8_lossy(&[out.stdout, out.stderr].concat()).into_owned();
                assert_eq!(out.status.code(), Some(code), "{mode} {target}: {said}");
                if code == 1 {
                    for words in ["base.Bad.Sub", "module `base.Bad`", "never closed"] {
                        assert!(said.contains(words), "{mode} {target}: {said}");
                    }
                }
            };
            if mode == "populated" {
                check(clear, 0);
                assert!(std::fs::read_dir(&cache).expect("cache").next().is_some());
            }
            check(collision, 1);
            check(clear, 0);
            if mode == "disabled" {
                assert!(!cache.exists());
            }
        }
    }
}
