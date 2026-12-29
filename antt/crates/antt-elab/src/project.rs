// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

//! The project file (docs/packaging.md §2.2, §3.3): what an out-of-Bazel `antt` — the command
//! line, the language server — reads to learn which LIBRARIES exist and where their sources
//! are, the moment it has to read a second file. There is no manifest-free mode: a file is checked as the module that the project file found by walking up from it, or else from the
//! working directory ([`Project::locate`]), makes it, or not at all (`crate::session::resolver_for`). Inside a Bazel action
//! nothing here runs (an action gets its inputs on its command line).
//!
//! The format is a few lines of JSON, `antt-project.json`, one file for each project (`project/file.rs`). Any key that antt does not read is ignored, and
//! collected ([`Project::unread_note`]). A file imports modules of its own project and of those that its project mounts; any other is an error that names it.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

mod file;

/// The project file's name, looked for in the file's directory and each ancestor, and else in the working directory and each of its ancestors ([`Project::locate`]).
pub const PROJECT_FILE: &str = "antt-project.json";

/// The key under which the file names the native extensions that it enables.
pub const NATIVE_EXTENSIONS: &str = "native-extensions";
/// The key under which the file names the axioms that it accepts.
pub const AXIOMS: &str = "axioms";

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Library {
    pub name: String,
    pub source: Source,
    /// its declared dependencies: indices into [`Project::libraries`], in the order written
    pub deps: Vec<usize>,
}

/// Where a library's modules come from. Everything else about a library is the same for both: its name is the first segment
/// of its modules' names, its root module is named as the library, its modules form a tree in which a child that is not `pub`
/// is open to its parent and the modules below that, and they name the modules of the libraries that it declares as
/// dependencies.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Source {
    /// From files: the module `A.B` is the file `A/B.antt` under `src`. So it is for every library that is read from a
    /// project file.
    Folder {
        /// the `src/` root, absolute (or as absolute as the project file's own path)
        src: PathBuf,
    },
    /// From code: the plug-in that the host registers for the root of the library's name says what each module's children
    /// are, and supplies each module ([`crate::plugin::Plugin`], [`crate::plugin::WithPlugins`]). No key of the project
    /// file says this: it is for a library that a host adds to a [`Project`] as data.
    Plugin,
    /// From an interface ([`crate::interface`]): its modules come as parts.
    Interface { file: PathBuf },
}

impl Library {
    /// A library of files under `src`, whose `mod` lines say what is a module: what a project file declares.
    pub fn of_files(name: impl Into<String>, src: impl Into<PathBuf>, deps: Vec<usize>) -> Library {
        Library {
            name: name.into(),
            source: Source::Folder { src: src.into() },
            deps,
        }
    }

    /// The `src/` root under which its modules' files lie. `None`: they are no files ([`Source::Plugin`]).
    pub fn src(&self) -> Option<&Path> {
        match &self.source {
            Source::Folder { src } => Some(src),
            Source::Plugin | Source::Interface { .. } => None,
        }
    }
}

/// The project file and each library reached through a declared dependency.
/// Two different paths can both be outside the project.
#[derive(Debug, PartialEq, Eq)]
pub struct DependencyLocations {
    directory: PathBuf,
    file: PathBuf,
    libraries: Vec<(usize, Option<PathBuf>)>,
    outside: Vec<usize>,
}

impl DependencyLocations {
    /// Count a dependency by use only if both observations refer to the same roots.
    pub fn checked(self, project: &Project) -> Result<Vec<usize>, String> {
        let after = project.dependency_locations()?;
        if self != after {
            let at = self
                .libraries
                .iter()
                .zip(&after.libraries)
                .find(|(before, now)| before != now)
                .and_then(|((k, _), _)| project.libraries.get(*k))
                .and_then(Library::src)
                .unwrap_or(&project.file);
            return Err(format!(
                "{} changed during this check. Check the project again",
                at.display()
            ));
        }
        Ok(self.outside)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Project {
    /// where it was read from
    pub file: PathBuf,
    pub libraries: Vec<Library>,
    /// The native extensions that the file enables for every check of this project, as written
    /// (`"native-extensions": ["nat"]`). Whether a program has them, and whether each one's
    /// requirements are named, is asked where a session is opened ([`crate::session::natives_of`]): this crate knows
    /// no extension. The files that govern the project's dependencies are not asked: what is not named here or
    /// by the host is not enabled.
    pub native_extensions: Vec<String>,
    /// The axioms that the file accepts in every check of this project, by their whole names (`"axioms": ["lib.M.f"]`).
    /// The files that govern the project's dependencies are not asked.
    pub axioms: Vec<String>,
    /// where libraries are mounted for the texts of others, or for their own
    pub mounts: Vec<Mount>,
    /// the keys that antt does not read, each with the name of the mounted library in whose file it stands (`None`: in
    /// [`Project::file`]), sorted within each file. They change nothing ([`Project::unread_note`])
    pub unread: Vec<(Option<String>, String)>,
}

/// For the texts of the library `by`, the library `library` is mounted at the path `at`: they write `at` for its name, which they cannot write. It is `by` itself or one of its dependencies. What
/// lies on the way to `at` need be no module. But a path below `by`'s own is a child in its tree, once the module above declares it. The imports and `use` lines that a host states go by names; a leaf that it lends to a term goes by mounts, or by names if no text wrote it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Mount {
    pub by: usize,
    pub library: usize,
    pub at: String,
}

/// A module's address: its library (by position in the project) and its dotted name — its path
/// below the library's `src/` with `/` read as `.` and the `.antt` suffix dropped; a file `Lib.antt` ([`ROOT_FILE`]) is named by
/// its folder. So the library's ROOT module, whose file is `src/Lib.antt`, has the empty name.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct ModuleRef {
    pub library: usize,
    pub name: String,
}

/// The file of a library's root module, less `.antt`: `src/Lib.antt`.
/// The root module is named as the library, and its `mod` lines declare the modules whose
/// files stand beside it. Any other module may have its file in its folder under this name too.
pub const ROOT_FILE: &str = "Lib";

/// The advice for a file that can be no module.
pub(crate) const RENAME_OR_MOVE: &str = "; rename or move the file";

/// Whether `name` is a dotted module name that a text can write: one or more segments, each a name
/// with no path separator in it, so that an import can never name a file outside the library.
/// `Err` says what is wrong.
pub fn check_module_name(name: &str) -> Result<(), String> {
    if name.is_empty() {
        return Err("an empty module name".into());
    }
    for seg in name.split('.') {
        check_segment(name, seg)?;
    }
    if name.split('.').next() == Some("Prim") {
        return Err(format!(
            "`{name}`: `Prim`, `Prim.Axiom`, `Prim.Derive`, `Prim.Cof` and `Prim.Native.…` are antt's built-in modules; no library module may be named `Prim` or `Prim.…`"
        ));
    }
    Ok(())
}

/// Whether `segment` may stand as one segment of a module's name: what [`check_module_name`] asks of each segment, for a host that builds a name from its own parts and checks
/// each part first. A text with a dot in it is refused. `check_module_name` also refuses `Prim` as a first segment, and this call does not. `Err` says what is wrong.
pub fn check_module_segment(segment: &str) -> Result<(), String> {
    if segment.is_empty() {
        return Err("an empty segment of a module's name".into());
    }
    if segment.contains('.') {
        return Err(format!(
            "`{segment}` is not one segment of a module's name: a dot separates two segments"
        ));
    }
    check_segment(segment, segment)
}

/// [`check_module_name`]'s test of `seg`, one segment of `name`, which holds no dot. The error quotes `name`.
fn check_segment(name: &str, seg: &str) -> Result<(), String> {
    if seg.is_empty() {
        return Err(format!("`{name}` has an empty segment"));
    }
    if seg == "deriving" {
        return Err(format!(
            "`{name}`: `deriving` cannot be a module name segment: it is a reserved word"
        ));
    }
    if seg.contains(antt_text::atoms::HOLE) {
        return Err(format!(
            "`{name}`: `◌` cannot stand in a module name (it marks an operator's argument place)"
        ));
    }
    // (the loader takes the longest beginning of a `use` path that is a module, and would take `a.b.*` for this one)
    if seg == "*" {
        return Err(format!(
            "`{name}`: `*` cannot be a module name segment (`from a.b use *` brings every name of the module `a.b`)"
        ));
    }
    // a segment is a run of the lexer's name characters, so that an `import` can write it, minus
    // `/`, `\` and `:`, which a path could use to leave the library. White space would also break
    // the cache, which writes a constructor as `<data type> <constructor>` (crate::artifact, NAMES)
    if let Some(c) = seg
        .chars()
        .find(|&c| matches!(c, '/' | '\\' | ':') || !crate::token::is_name_char(c))
    {
        return Err(format!(
            "`{name}` is not a module name: the character U+{:04X} cannot stand in a segment (a segment is written like any name, with no white space and none of `( ) {{ }} ; , @ \" « »`, and may not contain `/`, `\\` or `:`): modules are named by dotted path below the library's `src/`, `Data.Vec` for `src/Data/Vec.antt`",
            c as u32
        ));
    }
    // (A text writes a segment as it writes a name, bare or in `« »`. Only these can still be none, and to ask runs the lexer.)
    if (seg == "_" || seg.starts_with('?'))
        && let Err(why) = crate::names::Name::atom(seg)
    {
        return Err(format!("`{name}` is not a module name: {why}"));
    }
    Ok(())
}

/// Whether a reader cannot take `c` in by eye.
fn hidden(c: char) -> bool {
    c == '\n' || antt_text::lexer::is_forbidden(c)
}

/// `text` with each such character, quote and backslash written out.
fn written_out(text: &str) -> String {
    // (not `{text:?}`: that escapes by Rust's notion of what prints, which lets through a blank
    // such as U+2800 and every right-to-left letter)
    (text.chars())
        .map(|c| match c {
            '"' | '\\' => format!("\\{c}"),
            c if hidden(c) => format!("\\u{{{:x}}}", u32::from(c)),
            c => c.to_string(),
        })
        .collect()
}

/// What is wrong with `name`, a file's or a directory's, if a reader cannot take it in by eye: it is
/// not UTF-8, it holds a newline or a character no antt text may hold
/// ([`antt_text::lexer::is_forbidden`]: one that is not drawn, or changes how its neighbors are),
/// or it begins or ends with a space. The name is shown with each such character written out
/// (`"Thm.antt\u{200b}"`).
pub fn unreadable_name(name: &std::ffi::OsStr) -> Option<String> {
    let shown = written_out(&name.to_string_lossy());
    let Some(text) = name.to_str() else {
        return Some(format!(
            "the name \"{shown}\" is not UTF-8 (\u{fffd} stands for what is not)"
        ));
    };
    if let Some(c) = text.chars().find(|&c| hidden(c)) {
        let what = antt_text::lexer::forbidden_what(c).unwrap_or_else(|| "a newline".into());
        return Some(format!(
            "the name \"{shown}\" cannot be read by eye ({what})"
        ));
    }
    (text.starts_with(' ') || text.ends_with(' '))
        .then(|| format!("the name \"{shown}\" begins or ends with a space"))
}

/// All decisions about a module use the same result, including a failed lookup.
pub(crate) type Look<'a> = dyn FnMut(&Path) -> Inspection + 'a;
pub(crate) type Inspection = Result<Option<Place>, String>;

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum SourceError {
    TwoFiles(String),
    Unavailable(String),
}

impl From<String> for SourceError {
    fn from(why: String) -> Self {
        Self::Unavailable(why)
    }
}

impl SourceError {
    pub(crate) fn message(self) -> String {
        match self {
            Self::TwoFiles(why) | Self::Unavailable(why) => why,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct Place {
    kind: std::fs::FileType,
    regular: bool,
}

fn inspect(p: &Path) -> Inspection {
    let failed = |e| format!("cannot inspect {}: {e}", p.display());
    let kind = match p.symlink_metadata() {
        Ok(meta) => meta.file_type(),
        Err(e) if nothing_is_there(&e) => return Ok(None),
        Err(e) => return Err(failed(e)),
    };
    let regular = if kind.is_symlink() {
        match p.metadata() {
            Ok(meta) => meta.is_file(),
            Err(e) if nothing_is_there(&e) => false,
            Err(e) => return Err(failed(e)),
        }
    } else {
        kind.is_file()
    };
    Ok(Some(Place { kind, regular }))
}

/// Only links matter on the way down to a file. The editor also watches the
/// kind of each file and whether a link still leads to a regular file.
fn watched(path: &Path, seen: Inspection) -> Option<Option<Place>> {
    seen.ok()
        .map(|what| what.filter(|p| p.kind.is_symlink() || path.extension().is_some()))
}

type Watch = (String, Option<Option<Place>>);
type Watches = BTreeMap<PathBuf, Watch>;
type Snapshot = BTreeMap<PathBuf, Inspection>;

#[derive(Clone, Default)]
pub(crate) struct Looked {
    notes: Option<Arc<Mutex<Watches>>>,
    paths: Option<Arc<Mutex<Snapshot>>>,
}

impl Looked {
    pub(crate) fn for_a_run() -> Looked {
        Looked {
            notes: None,
            paths: Some(Default::default()),
        }
    }

    pub(crate) fn noted() -> Looked {
        Looked {
            notes: Some(Default::default()),
            paths: Some(Default::default()),
        }
    }

    pub(crate) fn keep(&mut self, keeps: bool) {
        if keeps {
            self.paths.get_or_insert_with(Default::default);
        } else {
            self.paths = None;
        }
    }

    pub(crate) fn at(&self, module: &str, path: &Path) -> Inspection {
        let seen = match &self.paths {
            None => inspect(path),
            Some(paths) => {
                let mut paths = paths.lock().unwrap_or_else(PoisonError::into_inner);
                paths
                    .entry(path.into())
                    .or_insert_with(|| inspect(path))
                    .clone()
            }
        };
        if let Some(all) = &self.notes {
            let now = watched(path, seen.clone());
            let mut all = all.lock().unwrap_or_else(PoisonError::into_inner);
            let first = (all.entry(path.into())).or_insert_with(|| (module.into(), now));
            first.1.take_if(|it| Some(*it) != now);
        }
        seen
    }

    /// A mount or interface can supply a module only after both source paths are clear.
    pub(crate) fn a_file_of(&self, name: &str, project: &Project) -> Option<Result<bool, String>> {
        let m = project.module_named(name)?;
        project.libraries[m.library].src()?;
        Some(
            project
                .source_file(&m, &mut |p| self.at(name, p))
                .map(|file| file.is_some_and(|(_, present)| present))
                .map_err(SourceError::message),
        )
    }

    pub(crate) fn absorb(&self, other: &Looked) {
        if let (Some(all), Some(more)) = (&self.notes, &other.notes) {
            let more = (more.lock().unwrap_or_else(PoisonError::into_inner)).clone();
            let mut all = all.lock().unwrap_or_else(PoisonError::into_inner);
            for (path, (module, was)) in more {
                let first = all.entry(path).or_insert((module, was));
                first.1.take_if(|it| Some(*it) != was);
            }
        }
    }

    /// The paths at which something else stands now, each with its module.
    pub(crate) fn changed(&self) -> Vec<(PathBuf, String)> {
        let all = (self.notes.iter()).map(|it| it.lock().unwrap_or_else(PoisonError::into_inner));
        let moved = |(path, (module, was)): (&PathBuf, &Watch)| {
            (was.is_none() || *was != watched(path, inspect(path)))
                .then(|| (path.clone(), module.clone()))
        };
        all.flat_map(|all| Vec::from_iter(all.iter().filter_map(moved)))
            .collect()
    }
}

/// `p` as the file system resolves it (symlinks followed) when it exists, else [`normalize`]d —
/// the one notion of "the same root" this module compares by.
fn resolved(p: &Path) -> PathBuf {
    std::fs::canonicalize(p).unwrap_or_else(|_| normalize(p))
}

/// Whether `e` says that nothing lies at a path, and not that the system could not look.
fn nothing_is_there(e: &std::io::Error) -> bool {
    use std::io::ErrorKind::{NotADirectory, NotFound};
    matches!(e.kind(), NotFound | NotADirectory)
}

/// `Err` if the system cannot say where `place` is (for example `PermissionDenied`, symlink loop,
/// or a path that is too long), or if a missing path has unresolved `..` or lies behind an unreadable or
/// uncanonicalizable ancestor. It would otherwise be compared as written and could pass for another.
fn has_a_real_path(place: &Path) -> Result<(), String> {
    match std::fs::canonicalize(place) {
        Ok(_) => Ok(()),
        Err(e) if nothing_is_there(&e) => {
            if place
                .components()
                .any(|c| matches!(c, Component::ParentDir))
            {
                // A mount such as ../dep may have no src yet. Only accept
                // the missing leaf if the OS resolved the entire parent
                // and lexical normalization would name that same directory.
                if let Some(parent) = place.parent()
                    && place.file_name().is_some()
                    && parent.is_dir()
                    && std::fs::canonicalize(parent).is_ok_and(|real| real == normalize(parent))
                {
                    return Ok(());
                }
                return Err(format!("{} has no real path: {e}", place.display()));
            }
            for ancestor in place.ancestors().skip(1) {
                if ancestor.as_os_str().is_empty() {
                    break;
                }
                match std::fs::canonicalize(ancestor) {
                    Ok(_) => return Ok(()),
                    Err(ae) if nothing_is_there(&ae) => continue,
                    Err(ae) => {
                        return Err(format!("{} has no real path: {ae}", place.display()));
                    }
                }
            }
            Ok(())
        }
        Err(e) => Err(format!("{} has no real path: {e}", place.display())),
    }
}

/// The source roots of a project's libraries, in the libraries' order, and the folders asked about so far, each as the
/// file system resolved it when it was first wanted ([`Project::modules_of`]).
struct Roots {
    /// (`None`: the library's modules are no files, or its root could not be canonicalized)
    roots: Vec<Option<PathBuf>>,
    /// for each canonical root the first library that has it
    first_at: crate::hash::Map<PathBuf, usize>,
    folders: crate::hash::Map<PathBuf, Option<PathBuf>>,
}

impl Roots {
    fn of(project: &Project) -> Roots {
        let roots: Vec<Option<PathBuf>> = (project.libraries.iter())
            .map(|l| l.src().and_then(Self::real))
            .collect();
        let mut first_at = crate::hash::Map::default();
        for (k, root) in roots.iter().enumerate() {
            if let Some(root) = root {
                first_at.entry(root.clone()).or_insert(k);
            }
        }
        Roots {
            roots,
            first_at,
            folders: Default::default(),
        }
    }

    /// `p` with its symbolic links followed; for a non-existent path with no `..` and readable
    /// ancestors, its normalized form; `None` if canonicalization fails closed (`PermissionDenied`,
    /// symlink loop, overlong path, or `..` over a missing component).
    fn real(p: &Path) -> Option<PathBuf> {
        match std::fs::canonicalize(p) {
            Ok(real) => Some(real),
            Err(e) if nothing_is_there(&e) && has_a_real_path(p).is_ok() => Some(p.to_path_buf()),
            Err(_) => None,
        }
    }

    /// [`Self::real`], once for each folder. One that is no link lies under its own name in the folder above it.
    fn real_folder(&mut self, folder: &Path) -> Option<PathBuf> {
        let (mut top, mut below) = (folder, Vec::new());
        while !self.folders.contains_key(top)
            && let Some(above) = top.parent().filter(|it| !it.as_os_str().is_empty())
            && let Some(name) = top.file_name()
            && top.symlink_metadata().is_ok_and(|it| it.is_dir())
        {
            below.push((top, name));
            top = above;
        }
        let known = self.folders.entry(top.to_path_buf());
        let Some(mut real) = known.or_insert_with(|| Self::real(top)).clone() else {
            for (folder, _) in below {
                self.folders.insert(folder.to_path_buf(), None);
            }
            return None;
        };
        for (folder, name) in below.into_iter().rev() {
            real.push(name);
            self.folders
                .insert(folder.to_path_buf(), Some(real.clone()));
        }
        Some(real)
    }

    /// The first library whose `src/` holds `path`, and `path` below that root ([`Project::module_of`] says how the
    /// two are resolved).
    fn holding(&mut self, path: &Path) -> Option<(usize, PathBuf)> {
        let path = match (path.parent(), path.file_name()) {
            (Some(within), Some(name)) if !within.as_os_str().is_empty() => {
                self.real_folder(within)?.join(name)
            }
            (_, Some(name)) => self.real_folder(Path::new("."))?.join(name),
            _ => Self::real(path)?,
        };
        // (a root holds `path` if it is `path` or a folder above it, so those are looked up; the empty root holds every path)
        let above = path.ancestors().chain([Path::new("")]);
        let k = above
            .filter_map(|folder| self.first_at.get(folder).copied())
            .min()?;
        let root = self.roots[k].as_ref().expect("found by its root");
        Some((k, path.strip_prefix(root).ok()?.to_path_buf()))
    }
}

/// `p` made absolute and lexically normalized (`.` dropped, `..` folded), for comparing roots.
fn normalize(p: &Path) -> PathBuf {
    use std::path::Component;
    let p = absolute(p);
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            c => out.push(c),
        }
    }
    out
}

/// The nearest `antt-project.json` in `folder` or above it. Whatever bears the name is the project file: a folder,
/// a dangling link, or an unreadable path of that name cannot be read, and is not passed over for a project file further up. A folder that
/// the rest of the path leaves again by a `..` does not stand above it: `/work`, in `/work/../lone`.
fn project_file_above(folder: &Path) -> Option<PathBuf> {
    let stays_below = |above: &&Path| {
        let rest = folder.strip_prefix(above).expect("one of its ancestors");
        let mut depth = 0_i64;
        rest.components().all(|c| {
            depth += match c {
                Component::ParentDir => -1,
                Component::Normal(_) => 1,
                _ => 0,
            };
            depth >= 0
        })
    };
    (folder.ancestors().filter(stays_below))
        .map(|above| above.join(PROJECT_FILE))
        .find(|candidate| !(candidate.symlink_metadata()).is_err_and(|e| nothing_is_there(&e)))
}

/// The text of the project file at `file`. Only a regular file, or a link to one, is opened: to read a pipe of that
/// name would wait for ever.
fn text_of(file: &Path) -> std::io::Result<String> {
    match std::fs::metadata(file)?.is_file() {
        true => std::fs::read_to_string(file),
        false => Err(std::io::Error::other("it is not a regular file")),
    }
}

fn absolute(path: &Path) -> PathBuf {
    std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf())
}

/// The project file to read for `path`, which is absolute so that the search passes the working directory's ancestors. `false`: it was found from the working directory, and may not include `path`.
fn file_for(path: &Path) -> Option<(PathBuf, bool)> {
    let written = match path.is_dir() {
        true => path,
        false => path.parent()?,
    };
    let above = project_file_above(written)
        .or_else(|| project_file_above(&std::fs::canonicalize(written).ok()?));
    let here = || project_file_above(&std::env::current_dir().ok()?);
    (above.map(|it| (it, true))).or_else(|| Some((here()?, false)))
}

impl Project {
    /// The project file governing `path` (a source file or directory): the nearest
    /// `antt-project.json` in its directory or above. `Ok(None)` when there is none; an `Err` names a
    /// project file that exists but cannot be read. The folders above `path` are taken as it is written; if none of
    /// them has a project file, as the file system resolves its folder, so that a file reached through a link that
    /// stands in no project has the project of the folder that it really lies in.
    ///
    /// If no project file stands above `path` either way, the nearest one in the WORKING DIRECTORY or above it is taken, provided that the source root of one of its
    /// libraries holds `path` ([`Project::library_holding`]): a library's `src` may lie outside its project's folder, `"src": "../gen/l"`, and then nothing above its files says which
    /// project they belong to. One that holds `path` in no library is passed over: `path` is not its concern. One that cannot be read is an `Err`, as one above `path` is: antt
    /// cannot tell whose concern `path` is.
    pub fn locate(path: &Path) -> Result<Option<Project>, String> {
        has_a_real_path(path)?;
        let path = &absolute(path);
        let Some((file, above)) = file_for(path) else {
            return Ok(None);
        };
        let project = Project::read(&file)?;
        Ok((above || project.library_holding(path).is_some()).then_some(project))
    }

    /// `Err`: the project file that [`Project::locate`] finds for `path`, or the one above the file that `path` leads to through links, cannot be read or is refused for its own text. Mounts are not followed.
    pub(crate) fn own_file_is_read(path: &Path) -> Result<(), String> {
        has_a_real_path(path)?;
        let found = file_for(&absolute(path)).map(|(file, _)| file);
        let real = std::fs::canonicalize(path).ok();
        let above_the_real = real.and_then(|real| project_file_above(real.parent()?));
        (found.into_iter().chain(above_the_real))
            .try_for_each(|file| file::read_alone(&file, &Project::text(&file)?))
    }

    fn text(file: &Path) -> Result<String, String> {
        text_of(file).map_err(|e| format!("{}: cannot read the project file: {e}", file.display()))
    }

    /// Reads the project file at `file`, and the files of the projects that it mounts.
    pub fn read(file: &Path) -> Result<Project, String> {
        Project::parse(file, &Project::text(file)?)
    }

    /// [`Project::read`], as if `file` held `text`.
    pub fn parse(file: &Path, text: &str) -> Result<Project, String> {
        file::read(file, text)
    }

    /// What to tell whoever wrote the files, if they hold a key that antt does not read: such a key is
    /// ignored, so a mistyped `"mounts"` leaves its library with no dependencies.
    pub fn unread_note(&self) -> Option<String> {
        let unread = self.unread.iter().map(|(library, key)| {
            let key = written_out(key);
            match library {
                Some(l) => format!("the key \"{key}\" in the file of library \"{l}\""),
                None => format!("the key \"{key}\""),
            }
        });
        (!self.unread.is_empty()).then(|| {
            format!(
                "note: antt ignores {} (mistyped?). It reads only {}",
                unread.collect::<Vec<_>>().join(", "),
                file::KEYS.map(|k| format!("\"{k}\"")).join(", ")
            )
        })
    }

    /// `self`, if its libraries' source roots lie apart and their dependencies form no cycle.
    fn held_together(self) -> Result<Project, String> {
        let project = self;
        let bad = |what: String| format!("{}: {what}", project.file.display());
        // no library's source root may equal or contain another's: a file under both would be
        // two modules of one session under two names (roots resolved on disk where they exist,
        // lexically otherwise)
        let of_files: Vec<(&Library, &Path)> =
            (project.libraries.iter().filter_map(|l| Some((l, l.src()?)))).collect();
        let roots: Vec<PathBuf> = (of_files.iter().map(|(_, src)| resolved(src))).collect();
        // (sorted as paths, by component, a root comes right before what lies under it, so neighbors show whether
        // there is such a pair; the walk over all pairs only names the first in the file's order)
        let mut in_order: Vec<&PathBuf> = roots.iter().collect();
        in_order.sort_unstable();
        let nested = in_order.windows(2).any(|w| w[1].starts_with(w[0]));
        let rooted = || of_files.iter().zip(&roots);
        for (i, ((a, a_src), pa)) in rooted().enumerate().filter(|_| nested) {
            for ((b, b_src), pb) in rooted().skip(i + 1) {
                if pa.starts_with(pb) || pb.starts_with(pa) {
                    return Err(bad(format!(
                        "libraries \"{}\" ({}) and \"{}\" ({}) have the same or nested source roots — every module must lie in exactly one library",
                        a.name,
                        a_src.display(),
                        b.name,
                        b_src.display()
                    )));
                }
            }
        }
        // acyclic (a session loads dependencies before dependents; the build will check them so)
        if let Some(cycle) = project.dependency_cycle() {
            return Err(bad(format!(
                "the libraries' dependencies form a cycle: {}",
                cycle.join(" → ")
            )));
        }
        Ok(project)
    }

    /// A cycle among the libraries' declared dependencies, by name (closing on its first), if any. No project file has one
    /// ([`Project::parse`]); a value that a host builds by hand can.
    pub(crate) fn dependency_cycle(&self) -> Option<Vec<String>> {
        // 0 = unvisited, 1 = on the path, 2 = done
        let mut state = vec![0u8; self.libraries.len()];
        for root in 0..self.libraries.len() {
            if state[root] != 0 {
                continue;
            }
            state[root] = 1;
            // the path from `root`: each library, and which of its dependencies comes next
            let mut path = vec![(root, 0)];
            while let Some(&(k, next)) = path.last() {
                let Some(&d) = self.libraries[k].deps.get(next) else {
                    state[k] = 2;
                    path.pop();
                    continue;
                };
                path.last_mut().expect("just read").1 += 1;
                if state[d] == 1 {
                    let start = path.iter().position(|&(x, _)| x == d).unwrap_or(0);
                    let cycle = path[start..].iter().map(|&(i, _)| i).chain([d]);
                    return Some(cycle.map(|i| self.libraries[i].name.clone()).collect());
                }
                if state[d] == 0 {
                    state[d] = 1;
                    path.push((d, 0));
                }
            }
        }
        None
    }

    /// What is wrong with [`Project::mounts`], if anything.
    pub(crate) fn ill_mounted(&self) -> Option<String> {
        let lost = |it: &&Mount| it.by.max(it.library) >= self.libraries.len();
        if let Some(it) = self.mounts.iter().find(lost) {
            return Some(format!("the mount at `{}` names no library", it.at));
        }
        if self.mounts.is_empty() {
            return None;
        }
        let children = self.mounted_children();
        let (mut paths, mut places) = (BTreeSet::new(), BTreeSet::new());
        let mounted = BTreeSet::from_iter(self.mounts.iter().map(|it| (it.by, it.library)));
        let names = self.libraries.iter().map(|it| &*it.name);
        let named = BTreeSet::from_iter(names.zip(0..));
        let sorted = |it: &Library| BTreeSet::from_iter(it.deps.iter().copied());
        let deps = Vec::from_iter(self.libraries.iter().map(sorted));
        // (whether the texts of `by` write `name` for a library of that name: their own or a dependency, which is not mounted for them)
        let in_sight_by_its_name = |by: usize, name: &str| {
            (named.range((name, 0)..=(name, usize::MAX))).any(|&(_, library)| {
                (library == by || deps[by].contains(&library)) && !mounted.contains(&(by, library))
            })
        };
        let all = BTreeSet::from_iter(children.iter().flatten().map(String::as_str));
        let in_a_child = |it: &String| {
            it.match_indices('.')
                .any(|(dot, _)| all.contains(&it[..dot]))
        };
        self.mounts.iter().zip(&children).find_map(|(it, child)| {
            let (by, name) = (&self.libraries[it.by], &self.libraries[it.library].name);
            // (a mount below the library's own path stands among its modules, so that part of the path is held to the rule for modules' names)
            let below = child.iter().map(|child| &child[by.name.len() + 1..]);
            let mut names = std::iter::once(&*it.at).chain(below);
            let why = match names.try_for_each(check_module_name) {
                Err(why) => why,
                _ if child.is_some() && it.library == it.by => {
                    "a library is no child in its own tree".to_string()
                }
                _ if child.as_ref().is_some_and(in_a_child) => {
                    "the path lies in a library that is itself mounted as a child".to_string()
                }
                _ if crate::names::Name::atom(name).is_err() => "its name is no name".to_string(),
                _ if it.by != it.library && !deps[it.by].contains(&it.library) => {
                    "it is no dependency of that library".to_string()
                }
                _ if !paths.insert((it.by, &*it.at))
                    || (child.as_ref()).is_some_and(|child| !places.insert((it.by, child))) =>
                {
                    "something is mounted there already".to_string()
                }
                _ if in_sight_by_its_name(it.by, &it.at) => {
                    "another library stands there under its own name".to_string()
                }
                _ => return None,
            };
            Some(format!(
                "library `{name}` cannot be mounted at `{}` for library `{}`: {why}",
                it.at, by.name
            ))
        })
    }

    /// For each mount, if it lies in the tree of its own library: the whole name of the child that it is.
    pub(crate) fn mounted_children(&self) -> Vec<Option<String>> {
        let mut own = vec![Vec::new(); self.libraries.len()];
        for it in self.mounts.iter().filter(|it| it.by == it.library) {
            own[it.by].push(&it.at);
        }
        let child = |it: &Mount| {
            let name = &self.libraries[it.by].name;
            let by_name = own[it.by].is_empty().then_some(name);
            let below = (own[it.by].iter().copied().chain(by_name))
                .filter_map(|own| it.at.strip_prefix(&**own)?.strip_prefix('.'))
                .min_by_key(|below| below.len())?;
            Some(format!("{name}.{below}"))
        };
        self.mounts.iter().map(child).collect()
    }

    /// The library named `name`, by position.
    pub fn library(&self, name: &str) -> Option<usize> {
        self.libraries.iter().position(|l| l.name == name)
    }

    /// Which module the source file `path` is: the library whose `src/` contains it and its
    /// dotted name there; `None` when it lies in no library of this project. The root, and the FOLDER
    /// `path` stands in, are resolved as the file system allows (so a path given through a link to a
    /// folder is named by the real folder); `path`'s own last name is kept. A module is named by the
    /// place of its entry under the root, as an `import` finds it ([`Project::path_of`]), whether that
    /// entry is a file or a symbolic link to one.
    pub fn module_of(&self, path: &Path) -> Option<ModuleRef> {
        self.modules_of([path]).pop().flatten()
    }

    /// [`Project::module_of`] for each of `paths`, in their order. The libraries' roots are resolved once for all of them,
    /// and a folder once for all the files in it.
    pub fn modules_of<'p>(
        &self,
        paths: impl IntoIterator<Item = &'p Path>,
    ) -> Vec<Option<ModuleRef>> {
        let mut roots = Roots::of(self);
        (paths.into_iter())
            .map(|path| Self::named_below(roots.holding(path)?))
            .collect()
    }

    /// The module whose file lies at `rel` below the root of the library `library`.
    fn named_below((library, rel): (usize, PathBuf)) -> Option<ModuleRef> {
        let stem = rel.to_str()?.strip_suffix(".antt")?;
        let separators = ['/', std::path::MAIN_SEPARATOR];
        if stem.is_empty() || (stem.split(separators)).any(|s| s.is_empty() || s.contains('.')) {
            return None;
        }
        let name = stem.replace(separators, ".");
        let name = match name.strip_suffix(ROOT_FILE) {
            Some(folder) if folder.is_empty() || folder.ends_with('.') => {
                folder.trim_end_matches('.').to_string()
            }
            _ => name,
        };
        Some(ModuleRef { library, name })
    }

    /// The library whose `src/` holds `path`, whether or not its place there gives it a module name.
    pub fn library_holding(&self, path: &Path) -> Option<usize> {
        (Roots::of(self).holding(path)).map(|(library, _)| library)
    }

    /// Where module `m`'s source lives, below the library's `src/` (whether or not the file exists). `None`: the library's
    /// modules are no files ([`Source::Plugin`]).
    ///
    /// # Panics
    /// If `m.name` fails [`check_module_name`] ([`Project::resolve`] never gives such a name).
    pub fn path_of(&self, m: &ModuleRef) -> Option<PathBuf> {
        let src = self.libraries[m.library].src()?;
        if m.name.is_empty() {
            return Some(src.join(format!("{ROOT_FILE}.antt")));
        }
        if let Err(why) = check_module_name(&m.name) {
            panic!(
                "Project::path_of was given an invalid module name: {why}. Make ModuleRefs with Project::resolve, which checks the name."
            );
        }
        let [beside, inside] = Self::places_below(src, &m.name);
        Some(
            match matches!(inspect(&beside), Ok(None)) && matches!(inspect(&inside), Ok(Some(_))) {
                true => inside,
                false => beside,
            },
        )
    }

    /// The two places for the file of the module `name`: beside the folder of its children, `A/B.antt`, and in it, `A/B/Lib.antt`.
    fn places_below(src: &Path, name: &str) -> [PathBuf; 2] {
        let folder = name
            .split('.')
            .fold(src.to_path_buf(), |at, it| at.join(it));
        Self::places_at(&folder)
    }

    /// The two places for the file of the module whose children lie in `folder`.
    fn places_at(folder: &Path) -> [PathBuf; 2] {
        let inside = folder.join(format!("{ROOT_FILE}.antt"));
        [folder.with_extension("antt"), inside]
    }

    /// Resolve a source once for the loader, mounts, interfaces and carried parts.
    /// Keep the path on absence so the caller can name it in a diagnostic.
    pub(crate) fn source_file(
        &self,
        m: &ModuleRef,
        look: &mut Look<'_>,
    ) -> Result<Option<(PathBuf, bool)>, SourceError> {
        let Some(src) = self.libraries[m.library].src() else {
            return Ok(None);
        };
        let (file, found) = if m.name.is_empty() {
            let path = src.join(format!("{ROOT_FILE}.antt"));
            let found = look(&path)?;
            (path, found)
        } else {
            check_module_name(&m.name)?;
            let [beside, inside] = Self::places_below(src, &m.name);
            let mut folder = src.to_path_buf();
            let mut link = None;
            for part in m.name.split('.') {
                folder.push(part);
                if look(&folder)?.is_some_and(|p| p.kind.is_symlink()) {
                    link = Some(folder);
                    break;
                }
            }
            if let Some(link) = link {
                // A directory link is outside the module walk. A sibling file
                // still has its ordinary name and can be used on its own.
                if inside.parent() == Some(&link)
                    && let Some(place) = look(&beside)?
                {
                    (beside, Some(place))
                } else {
                    return Err(SourceError::Unavailable(format!(
                        "its file would be reached through {}, a symbolic link: no folder of modules is a link (a module's file stands at its real place under the source root)",
                        link.display()
                    )));
                }
            } else {
                match (look(&beside)?, look(&inside)?) {
                    (Some(_), Some(_)) => {
                        return Err(SourceError::TwoFiles(format!(
                            "it has two files, {} and {}: remove one, or rename the second if it is a module of its own (none is called `{ROOT_FILE}`)",
                            beside.display(),
                            inside.display()
                        )));
                    }
                    (None, Some(it)) => (inside, Some(it)),
                    (it, None) => (beside, it),
                }
            }
        };
        let Some(place) = found else {
            return Ok(Some((file, false)));
        };
        if place.regular {
            return Ok(Some((file, true)));
        }
        let problem = if place.kind.is_symlink() {
            "is a symbolic link that leads to no file"
        } else if place.kind.is_dir() {
            "is a folder, not a file"
        } else {
            "is no regular file (a FIFO, a socket or a device)"
        };
        Err(SourceError::Unavailable(format!(
            "{} {problem}",
            file.display()
        )))
    }

    /// The module that the path `import` names for a module of the library `from`: a path from a library's
    /// name on (docs/packaging.md §2.2). What its first segment may name is decided by `from`'s own
    /// declaration alone — itself and its declared dependencies — so that a module resolves its
    /// imports identically in every session that loads it, whatever else the project file lists.
    /// The rest names the module in that library, so that a module can be imported by its name
    /// ([`Project::name_of`]) wherever it can be imported at all.
    /// `Ok(None)`: the first segment is no such library. Strict deps follow: a library that `from`
    /// does not declare is none, and the session's refusal carries [`Project::undeclared_hint`].
    /// `Err`: it is no
    /// module's name ([`check_module_name`]).
    pub fn resolve(&self, from: usize, import: &str) -> Result<Option<ModuleRef>, String> {
        Self::resolve_by(import, |head| {
            let named = |&l: &usize| self.libraries[l].name == head;
            let declared = self.libraries[from].deps.iter().copied();
            std::iter::once(from).chain(declared).find(named)
        })
    }

    /// [`Project::resolve`], given how to find the library of a name among the library that the path is written in and what that declares.
    fn resolve_by(
        import: &str,
        declared_named: impl FnOnce(&str) -> Option<usize>,
    ) -> Result<Option<ModuleRef>, String> {
        check_module_name(import)?;
        let (head, rest) = import.split_once('.').unwrap_or((import, ""));
        let Some(lib) = declared_named(head) else {
            return Ok(None);
        };
        // (the library's name alone is its root module's)
        if !rest.is_empty() {
            check_module_name(rest)?;
        }
        Ok(Some(ModuleRef {
            library: lib,
            name: rest.to_string(),
        }))
    }

    /// For a "not found" of module `m`: when its first segment is the name of a library of this
    /// project that `m`'s library does not declare, the likely intent and its remedy (strict
    /// deps, docs/packaging.md §2.2); `None` otherwise.
    pub fn undeclared_hint(&self, m: &ModuleRef) -> Option<String> {
        self.undeclared_hint_by(m, |head| self.library(head))
    }

    /// [`Project::undeclared_hint`], given [`Project::library`].
    fn undeclared_hint_by(
        &self,
        m: &ModuleRef,
        library: impl FnOnce(&str) -> Option<usize>,
    ) -> Option<String> {
        let head = m.name.split('.').next()?;
        let lib = library(head)?;
        let own = &self.libraries[m.library];
        (lib != m.library && !own.deps.contains(&lib)).then(|| {
            // a library that (transitively) depends on the importer cannot be declared back
            if self.reachable(lib).contains(&m.library) {
                return format!(
                    "`{head}` is a library of this project that itself depends on `{}`, so `{}` cannot import its modules (dependencies are acyclic), and `{}` has no module `{}` of its own",
                    own.name,
                    own.name,
                    own.name,
                    // (a module's path as a text must write it; the libraries' names as the project file has them)
                    crate::names::written(&m.name)
                );
            }
            let declared: Vec<&str> = own
                .deps
                .iter()
                .map(|&d| self.libraries[d].name.as_str())
                .collect();
            format!(
                "`{head}` is a library of this project that library `{}` does not declare as a dependency ({}), and `{}` has no module `{}` of its own: to import `{head}`'s modules, add \"{head}\", with its folder, to \"mounts\" in {} (antt's docs/packaging.md §2.2: a file imports from its own library and from the libraries which that one mounts, not from what those mount)",
                own.name,
                if declared.is_empty() {
                    "it declares none".to_string()
                } else {
                    format!("it declares: {}", declared.join(", "))
                },
                own.name,
                crate::names::written(&m.name),
                self.file_of(own).display()
            )
        })
    }

    /// The project file of `library`: the one over its source root, or else the one from which the project was read.
    fn file_of(&self, library: &Library) -> PathBuf {
        let over = (library.src()).and_then(|src| project_file_above(&resolved(src)));
        let other = over.filter(|file| resolved(file) != resolved(&self.file));
        other.unwrap_or_else(|| self.file.clone())
    }

    /// Module `m`'s NAME, `<library>.<module>`: what names it in every session that meets it, its
    /// own library's and a dependent's alike, in kernel names, messages, reports and the cache.
    /// Two spellings of one module in import lines (a library's `import
    /// Data.Vec` of its own module, a dependent's `import mathlib.Data.Vec`: [`Project::resolve`])
    /// meet at it, so the module is loaded once.
    pub fn name_of(&self, m: &ModuleRef) -> String {
        match m.name.is_empty() {
            true => self.libraries[m.library].name.clone(),
            false => format!("{}.{}", self.libraries[m.library].name, m.name),
        }
    }

    /// What the name `name` ([`Project::name_of`]) stands for, if it begins with a library's name: that library, and the
    /// rest as the module's name in it. (A library's name alone is its root module's.) Whether there is such a module
    /// is not looked at.
    pub fn module_named(&self, name: &str) -> Option<ModuleRef> {
        Self::module_named_by(name, |head| self.library(head))
    }

    /// [`Project::module_named`], given [`Project::library`].
    fn module_named_by(
        name: &str,
        library: impl FnOnce(&str) -> Option<usize>,
    ) -> Option<ModuleRef> {
        let (head, rest) = name.split_once('.').unwrap_or((name, ""));
        Some(ModuleRef {
            library: library(head)?,
            name: rest.to_string(),
        })
    }

    /// Every library of the file in the order a check of the whole project takes them:
    /// dependencies before their dependents, otherwise as the file lists them. It is the order in which
    /// they are reported. Where each is checked in a session of its own, that session then finds its
    /// dependencies' modules already checked and cached (docs/packaging.md §4.3a "Names": one artifact per module).
    pub fn check_order(&self) -> Vec<usize> {
        let mut out: Vec<usize> = Vec::with_capacity(self.libraries.len());
        // (of each library, whether it is in `out`)
        let mut placed = vec![false; self.libraries.len()];
        while out.len() < self.libraries.len() {
            let before = out.len();
            for k in 0..self.libraries.len() {
                if !placed[k] && self.libraries[k].deps.iter().all(|&d| placed[d]) {
                    placed[k] = true;
                    out.push(k);
                }
            }
            // (acyclic, checked when the file was read — so every pass places a library; a value
            // built by hand with a cycle gets the rest in file order rather than no answer)
            if out.len() == before {
                out.extend((0..self.libraries.len()).filter(|&k| !placed[k]));
            }
        }
        out
    }

    /// The libraries that lie outside the project file's folder and on which another library depends. Outside: both as the
    /// path is written and where it leads on disk. So a link can bring a library in, and cannot take one out.
    pub fn outside_dependencies(&self) -> Vec<usize> {
        self.dependency_locations()
            .map(|paths| paths.outside)
            .unwrap_or_default()
    }

    /// Take this snapshot before checking and call [`DependencyLocations::checked`] afterward.
    pub fn dependency_locations(&self) -> Result<DependencyLocations, String> {
        let file = normalize(&self.file);
        let folder = file.parent().unwrap_or(&file);
        let canonical = |p: &Path| {
            std::fs::canonicalize(p).map_err(|why| format!("cannot inspect {}: {why}", p.display()))
        };
        let directory = canonical(&self.file.with_file_name("."))?;
        let file = canonical(&self.file)?;
        let mut libraries = Vec::new();
        let mut outside = Vec::new();
        let listed = self
            .libraries
            .iter()
            .flat_map(|l| &l.deps)
            .copied()
            .collect::<BTreeSet<_>>();
        for k in listed {
            let Some(src) = self.libraries[k].src() else {
                continue;
            };
            let target = match std::fs::canonicalize(src) {
                Ok(path) => Some(path),
                Err(why) if nothing_is_there(&why) => None,
                Err(why) => return Err(format!("cannot inspect {}: {why}", src.display())),
            };
            if let Some(path) = &target
                && !normalize(src).starts_with(folder)
                && !path.starts_with(&directory)
                && !path.starts_with(file.parent().unwrap_or(&file))
            {
                outside.push(k);
            }
            libraries.push((k, target));
        }
        Ok(DependencyLocations {
            directory,
            file,
            libraries,
            outside,
        })
    }

    /// The libraries reachable from `lib` through declared dependencies, itself first — the
    /// libraries whose modules a session of `lib` can come to hold. A function of the libraries'
    /// own declarations only.
    pub fn reachable(&self, lib: usize) -> Vec<usize> {
        // (a table of what is listed, so that the list is not searched)
        let mut listed = vec![false; self.libraries.len()];
        listed[lib] = true;
        let mut out = vec![lib];
        let mut i = 0;
        while i < out.len() {
            for &d in &self.libraries[out[i]].deps {
                if !std::mem::replace(&mut listed[d], true) {
                    out.push(d);
                }
            }
            i += 1;
        }
        out
    }

    /// Whether the file that is module `m` can be a module at all: its name is one that a path
    /// could write ([`check_module_name`]: not `Prim…`), and its first
    /// segment is not the name of its own library, with which every whole name of a module of that library begins. It may be
    /// spelled like another library: it then covers that library where it is in scope, in its parent's text.
    /// `Err` says why; the session refuses such a file wherever it is reached and
    /// the gates refuse it, as for `src/Prim.antt`.
    pub fn usable_module(&self, m: &ModuleRef) -> Result<(), String> {
        if m.name.is_empty() {
            return Ok(());
        }
        check_module_name(&m.name)?;
        let head = m.name.split('.').next().unwrap_or(&m.name);
        // (what a plug-in gives below the top has no file)
        let of_files = self.libraries[m.library].src().is_some();
        if head == ROOT_FILE || of_files && m.name.split('.').any(|name| name == ROOT_FILE) {
            return Err(format!(
                "`{}`: a file `{ROOT_FILE}.antt` is the file of the module in whose folder it lies, so no module is called `{ROOT_FILE}`, and none stands in a folder of that name{RENAME_OR_MOVE}",
                m.name
            ));
        }
        if self.libraries[m.library].name == head {
            return Err(format!(
                "`{}`: its first segment `{head}` is the name of its own library ({}) — every whole name of a module of `{head}` begins so, so no module at its top may be called that{RENAME_OR_MOVE}",
                m.name,
                self.file_of(&self.libraries[m.library]).display(),
            ));
        }
        Ok(())
    }
}

/// A [`Project`] that keeps what every import asks: which library has a name and, once a library is asked about, which
/// libraries it declares or reaches. Each method answers as the [`Project`] method of that name does, which walks the
/// libraries for each question. It owns its project, so that no library can be added behind its tables.
pub(crate) struct Indexed {
    project: Project,
    /// each library's place by its name. `None` where two bear one name, which no project file can say and a host's value
    /// can: then every question goes [`Project`]'s way
    by_name: Option<crate::hash::TextMap<String, usize>>,
    /// by library, made when first asked, for one with many dependencies: those, sorted
    declared: std::sync::Mutex<crate::hash::Map<usize, std::sync::Arc<[usize]>>>,
    /// once a file's module is asked for: the libraries' roots as the file system resolved them then
    roots: std::sync::Mutex<Option<Roots>>,
    grouped_mounts: std::sync::OnceLock<GroupedMounts>,
}

/// The mounts, grouped for [`Indexed::mounts_of`].
struct GroupedMounts {
    /// by library: the places in [`Project::mounts`] of those at the top of its tree
    top: Vec<Vec<usize>>,
    for_themselves: std::sync::Arc<[(String, String)]>,
    children: std::sync::Arc<[(String, String)]>,
}

impl Indexed {
    pub(crate) fn names_differ(&self) -> bool {
        self.by_name.is_some()
    }
}

/// (A clone begins with nothing asked. The tables stand behind locks, and not in cells, so that a resolver can be shared
/// between threads.)
impl Clone for Indexed {
    fn clone(&self) -> Indexed {
        Indexed::new(self.project.clone())
    }
}

/// What `lock` guards, also after a thread has panicked while it held the lock. Each table of [`Indexed`]'s only keeps
/// answers, and one that was not finished was not put in: so the next question is answered as if the first had not been asked.
fn held<T>(lock: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    lock.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl std::ops::Deref for Indexed {
    type Target = Project;
    fn deref(&self) -> &Project {
        &self.project
    }
}

impl Indexed {
    pub(crate) fn new(project: Project) -> Indexed {
        let mut by_name = crate::hash::TextMap::default();
        let names = project.libraries.iter().enumerate();
        let unlike = { names }.all(|(k, l)| by_name.insert(l.name.clone(), k).is_none());
        Indexed {
            project,
            by_name: unlike.then_some(by_name),
            declared: Default::default(),
            roots: Default::default(),
            grouped_mounts: Default::default(),
        }
    }

    /// Where libraries are mounted for the texts of `by`.
    pub(crate) fn mounts_of(&self, by: usize) -> antt_text::show::Mounts {
        let name = |it: &Mount| self.libraries[it.library].name.clone();
        let told = |it: &Mount| (it.at.clone(), name(it));
        let grouped = self.grouped_mounts.get_or_init(|| {
            let (mut top, mut children) = (vec![Vec::new(); self.libraries.len()], Vec::new());
            let all = &self.mounts;
            for (k, (it, child)) in all.iter().zip(self.mounted_children()).enumerate() {
                match child {
                    Some(child) => children.push((child, name(it))),
                    None => top[it.by].push(k),
                }
            }
            let mut own = Vec::from_iter(all.iter().filter(|it| it.by == it.library).map(told));
            own.sort_by(|a, b| a.1.cmp(&b.1));
            GroupedMounts {
                top,
                for_themselves: own.into(),
                children: children.into(),
            }
        });
        let mount = |&k: &usize| &self.mounts[k];
        let deps = self.libraries[by].deps.iter();
        let mut declared = Vec::from_iter(deps.map(|&it| self.libraries[it].name.clone()));
        declared.sort();
        antt_text::show::Mounts {
            top: grouped.top[by].iter().map(mount).map(told).collect(),
            children: std::sync::Arc::clone(&grouped.children),
            for_themselves: std::sync::Arc::clone(&grouped.for_themselves),
            declared: declared.into(),
            of: self.libraries[by].name.clone(),
        }
    }

    /// (The roots are resolved once for as long as this value is held, where [`Project::modules_of`] resolves them at each
    /// call: a check of a whole project asks once for each library.)
    pub(crate) fn modules_of<'p>(
        &self,
        paths: impl IntoIterator<Item = &'p Path>,
    ) -> Vec<Option<ModuleRef>> {
        let mut roots = held(&self.roots);
        let roots = roots.get_or_insert_with(|| Roots::of(&self.project));
        (paths.into_iter())
            .map(|path| Project::named_below(roots.holding(path)?))
            .collect()
    }

    /// The library named `head`, if it is `from` or one that `from` declares.
    fn declared_named(
        &self,
        by_name: &crate::hash::TextMap<String, usize>,
        from: usize,
        head: &str,
    ) -> Option<usize> {
        /// (a list as short as this is searched sooner than a sorted one is made)
        const FEW: usize = 16;
        let lib = *by_name.get(head)?;
        let deps = &self.project.libraries[from].deps;
        let declares = match deps.len() <= FEW {
            true => deps.contains(&lib),
            false => {
                let mut sorted = held(&self.declared);
                let sorted = sorted.entry(from).or_insert_with(|| {
                    let mut deps = deps.clone();
                    deps.sort_unstable();
                    deps.into()
                });
                sorted.binary_search(&lib).is_ok()
            }
        };
        (lib == from || declares).then_some(lib)
    }

    pub(crate) fn library(&self, name: &str) -> Option<usize> {
        match &self.by_name {
            Some(by_name) => by_name.get(name).copied(),
            None => self.project.library(name),
        }
    }

    pub(crate) fn resolve(&self, from: usize, import: &str) -> Result<Option<ModuleRef>, String> {
        match &self.by_name {
            Some(by_name) => {
                Project::resolve_by(import, |head| self.declared_named(by_name, from, head))
            }
            None => self.project.resolve(from, import),
        }
    }

    pub(crate) fn undeclared_hint(&self, m: &ModuleRef) -> Option<String> {
        self.project
            .undeclared_hint_by(m, |head| self.library(head))
    }

    pub(crate) fn module_named(&self, name: &str) -> Option<ModuleRef> {
        Project::module_named_by(name, |head| self.library(head))
    }

    pub(crate) fn usable_module(&self, m: &ModuleRef) -> Result<(), String> {
        self.project.usable_module(m)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A project of `libraries`, each by its name, source root and dependencies.
    fn of(libraries: &[(&str, &str, &[usize])]) -> Project {
        let each = |&(name, src, deps): &(&str, &str, &[usize])| {
            Library::of_files(name, src, deps.to_vec())
        };
        Project {
            file: PathBuf::from("p.json"),
            libraries: libraries.iter().map(each).collect(),
            native_extensions: Vec::new(),
            axioms: Vec::new(),
            mounts: Vec::new(),
            unread: Vec::new(),
        }
    }

    /// [`Indexed`] answers each question as [`Project`] does. The projects: a library that declares more than a short list
    /// holds, a chain, a library that nothing declares, a module named as a library; and the same with two libraries of
    /// one name, which only a host's value can have.
    #[test]
    fn the_index_answers_as_the_project_does() {
        let library = |name: &str, deps: Vec<usize>| {
            Library::of_files(name, format!("/nowhere/{name}"), deps)
        };
        let mut libraries: Vec<Library> = (0..40)
            .map(|k| {
                library(
                    &format!("l{k}"),
                    (k > 0 && k < 20).then(|| k - 1).into_iter().collect(),
                )
            })
            .collect();
        libraries.push(library("top", (10..40).collect()));
        libraries.push(library("apart", vec![]));
        // (an index twice, and the library itself, in a list that is too long to be searched as it is)
        libraries.push(library("odd", (0..20).chain([5, 5, 42]).collect()));
        let project = |libraries: &[Library]| Project {
            file: PathBuf::from("/nowhere/antt-project.json"),
            libraries: libraries.to_vec(),
            native_extensions: Vec::new(),
            axioms: Vec::new(),
            mounts: Vec::new(),
            unread: Vec::new(),
        };
        // (a resolver can be handed to another thread, and shared)
        fn is_send_and_sync<T: Send + Sync>() {}
        is_send_and_sync::<Indexed>();
        is_send_and_sync::<crate::session::ProjectModules>();
        let mut twice = libraries.clone();
        twice.push(library("l3", vec![5]));
        for plain in [project(&libraries), project(&twice)] {
            let indexed = Indexed::new(plain.clone());
            let names = [
                "l0", "l3", "l5", "l19", "l25", "l39", "top", "apart", "odd", "nobody", "Lib", "A",
            ];
            for name in names {
                assert_eq!(indexed.library(name), plain.library(name), "{name}");
                for rest in ["", ".A", ".l3.B", ".deriving"] {
                    let path = format!("{name}{rest}");
                    assert_eq!(
                        indexed.module_named(&path),
                        plain.module_named(&path),
                        "{path}"
                    );
                    for from in 0..plain.libraries.len() {
                        let (found, wanted) =
                            (indexed.resolve(from, &path), plain.resolve(from, &path));
                        assert_eq!(found, wanted, "{path} from {from}");
                        let m = ModuleRef {
                            library: from,
                            name: path.clone(),
                        };
                        assert_eq!(
                            indexed.undeclared_hint(&m),
                            plain.undeclared_hint(&m),
                            "{m:?}"
                        );
                        assert_eq!(indexed.usable_module(&m), plain.usable_module(&m), "{m:?}");
                    }
                }
            }
        }
    }

    /// A file belongs to the FIRST library, in the libraries' order, whose root holds it: with one root inside another (in
    /// either order), two libraries of one root, an empty root, a relative one, and a path that is a root. The oracle is a
    /// search of the roots one by one; and the index says what the project says.
    #[test]
    fn a_file_is_of_the_first_library_whose_root_holds_it() {
        let project = |roots: &[&str]| Project {
            file: PathBuf::from("/nowhere/antt-project.json"),
            libraries: (roots.iter().enumerate())
                .map(|(k, root)| Library::of_files(format!("l{k}"), *root, Vec::new()))
                .collect(),
            native_extensions: Vec::new(),
            axioms: Vec::new(),
            mounts: Vec::new(),
            unread: Vec::new(),
        };
        let paths = [
            "/nowhere/a/X.antt",
            "/nowhere/a/b/X.antt",
            "/nowhere/a/b/c/Y.antt",
            "/nowhere/a/b",
            "/nowhere/a/b.antt",
            "/nowhere/ab/X.antt",
            "/elsewhere/X.antt",
            "no-such-folder/X.antt",
            "no-such-folder/in/X.antt",
        ]
        .map(Path::new);
        for roots in [
            &["/nowhere/a", "/nowhere/a/b"][..],
            &["/nowhere/a/b", "/nowhere/a"],
            &["/nowhere/a/b/c", "/nowhere/a", "/nowhere/a/b", "/nowhere/a"],
            &["/nowhere/x", "", "/nowhere/a"],
            &["no-such-folder/in", "no-such-folder", "/nowhere/a/"],
            &["/nowhere/a/b.antt", "/nowhere/a"],
        ] {
            let plain = project(roots);
            // (none of these folders exists, so every root and folder is kept as it is written)
            let one_by_one = |path: &Path| {
                let held = |(k, root): (usize, &&str)| {
                    Some((k, path.strip_prefix(root).ok()?.to_path_buf()))
                };
                Project::named_below(roots.iter().enumerate().find_map(held)?)
            };
            let wanted: Vec<Option<ModuleRef>> =
                paths.iter().map(|path| one_by_one(path)).collect();
            assert_eq!(plain.modules_of(paths), wanted, "{roots:?}");
            assert_eq!(Indexed::new(plain).modules_of(paths), wanted, "{roots:?}");
        }
    }

    /// [`Project::modules_of`] says of each path what [`Project::module_of`] says of it by itself: in two libraries, in a
    /// folder and through a link to that folder, and outside every library.
    #[test]
    fn the_modules_of_many_paths_are_those_of_each() {
        let dir = std::env::temp_dir().join(format!("antt-project-many-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        for file in [
            "a/src/X.antt",
            "a/src/D/Y.antt",
            "a/src/D/Z.antt",
            "b/src/X.antt",
            "Loose.antt",
        ] {
            std::fs::create_dir_all(dir.join(file).parent().unwrap()).unwrap();
            std::fs::write(dir.join(file), "").unwrap();
        }
        for (folder, text) in [
            (
                "",
                r#"{ "name": "a", "src": "a/src", "mounts": { "b": "b" } }"#,
            ),
            ("b", r#"{ "name": "b" }"#),
        ] {
            std::fs::write(dir.join(folder).join(PROJECT_FILE), text).unwrap();
        }
        std::os::unix::fs::symlink(dir.join("a/src/D"), dir.join("link")).unwrap();
        let p = Project::read(&dir.join(PROJECT_FILE)).unwrap();
        let paths: Vec<PathBuf> = [
            "a/src/D/Y.antt",
            "b/src/X.antt",
            "a/src/D/Z.antt",
            "Loose.antt",
            "link/Y.antt",
            "a/src/X.antt",
        ]
        .map(|file| dir.join(file))
        .into_iter()
        // (a bare name stands in the folder that the process runs in, which is in no library of this project)
        .chain([PathBuf::from("X.antt")])
        .collect();
        let each: Vec<Option<ModuleRef>> = paths.iter().map(|path| p.module_of(path)).collect();
        let many = p.modules_of(paths.iter().map(|path| path.as_path()));
        let _ = std::fs::remove_dir_all(&dir);
        assert_eq!(many, each);
        let of = |library, name: &str| {
            Some(ModuleRef {
                library,
                name: name.into(),
            })
        };
        let expected = [
            of(0, "D.Y"),
            of(1, "X"),
            of(0, "D.Z"),
            None,
            of(0, "D.Y"),
            of(0, "X"),
            None,
        ];
        assert_eq!(each, expected);
    }

    #[test]
    fn parse_locate_and_map_modules() {
        let dir = std::env::temp_dir().join(format!("antt-project-test-{}", std::process::id()));
        let src = dir.join("lib").join("src");
        std::fs::create_dir_all(src.join("Data").join("Vec")).unwrap();
        std::fs::write(
            dir.join(PROJECT_FILE),
            r#"{ "name": "lib", "src": "lib/src" }"#,
        )
        .unwrap();
        let file = src.join("Data").join("Vec").join("Base.antt");
        std::fs::write(&file, "").unwrap();
        // found from a file two directories below it
        let p = Project::locate(&file).unwrap().expect("found");
        assert_eq!(p.libraries.len(), 1);
        assert_eq!(p.libraries[0].name, "lib");
        assert_eq!(p.libraries[0].src(), Some(&*dir.join("lib/src")));
        // module name = path below src/, dotted
        let m = p.module_of(&file).expect("inside the library");
        assert_eq!(
            m,
            ModuleRef {
                library: 0,
                name: "Data.Vec.Base".into()
            }
        );
        assert_eq!(
            p.path_of(&m),
            Some(src.join("Data").join("Vec").join("Base.antt"))
        );
        // an import names a module of the same library, from the library's name on
        assert_eq!(
            p.resolve(m.library, "lib.Data.Nat"),
            Ok(Some(ModuleRef {
                library: 0,
                name: "Data.Nat".into()
            }))
        );
        assert_eq!(p.resolve(m.library, "Data.Nat"), Ok(None));
        // reserved words are ordinary segments (a library may have `Foundations/Type.antt`)
        assert!(check_module_name("Foundations.Type").is_ok());
        assert!(check_module_name("Lin.V").is_ok());
        // an import cannot name a file outside src/, the same file under another spelling, or
        // the prelude's name
        for bad in [
            "/tmp/x/Evil",
            "Data/Nat",
            "Data..Nat",
            ".X",
            "X.",
            "C:Evil",
            "My Module",
            "Data.My Module",
            "A\u{a0}B",
            "A\u{200b}B",
            "A\u{1d173}",
            "A\u{2800}B",
            "A\u{e000}",
            "A\u{378}",
            "Foo(1)",
            "A;B",
            "Prim",
            "Prim.X",
            "F.deriving",
            "F.@where",
            "F._",
            "?x",
        ] {
            assert!(p.resolve(m.library, bad).is_err(), "{bad}");
            assert!(check_module_name(bad).is_err(), "{bad}");
        }
        // a Rust caller can write any name into a `ModuleRef`: `path_of` makes no path from a name
        // that would lead out of the library
        let outside = ModuleRef {
            library: 0,
            name: "a./etc/x".into(),
        };
        assert!(std::panic::catch_unwind(|| p.path_of(&outside)).is_err());
        // a file outside every library's src/ is no module
        assert_eq!(p.module_of(&dir.join("Loose.antt")), None);
        // no project file above: fine, None
        let elsewhere = std::env::temp_dir().join(format!("antt-noproject-{}", std::process::id()));
        std::fs::create_dir_all(&elsewhere).unwrap();
        assert!(
            matches!(Project::locate(&elsewhere.join("X.antt")), Ok(None))
                || dir
                    .ancestors()
                    .any(|a| a.join(PROJECT_FILE).is_file() && a != dir)
        );
        // keys that antt does not read: collected, sorted, and put in words
        let read = |text| Project::parse(Path::new("/nowhere/p.json"), text).unwrap();
        let mut p = read(r#"{"version":1,"name":"a","Mounts":0}"#);
        p.unread.push((Some("b".into()), "\u{2800}".into()));
        assert_eq!(
            p.unread_note().unwrap(),
            r#"note: antt ignores the key "Mounts", the key "version", the key "\u{2800}" in the file of library "b" (mistyped?). It reads only "name", "src", "mounts", "native-extensions", "axioms", "edition""#
        );
        assert_eq!(read(r#"{"name":"a","mounts":{}}"#).unread_note(), None);
        let _ = std::fs::remove_dir_all(&dir);
        let _ = std::fs::remove_dir_all(&elsewhere);
    }

    /// Libraries with declared dependencies (docs/packaging.md §2.2): an import whose first
    /// segment names a declared dependency is that library's module, with one name from
    /// wherever it is reached; strict deps; a library's name alone is its root module's; roots and dependencies that do not hold together.
    #[test]
    fn dependencies_between_libraries() {
        let (app, base, other) = (0, 1, 2);
        let p = of(&[
            ("app", "/w/app/src", &[base]),
            ("base", "/w/base/src", &[]),
            ("other", "/w/other/src", &[base]),
        ]);
        assert_eq!(p.library("base"), Some(base));
        assert_eq!(p.library("other"), Some(other));
        // a path begins with a library's name: a module at the top of the importing library is none
        assert_eq!(p.resolve(app, "Data.Vec"), Ok(None));
        assert_eq!(p.resolve(base, "Data.Vec"), Ok(None));
        // the dependency's prefix reaches the dependency
        let vec_of_base = ModuleRef {
            library: base,
            name: "Data.Vec".into(),
        };
        assert_eq!(
            p.resolve(app, "base.Data.Vec"),
            Ok(Some(vec_of_base.clone()))
        );
        // one name per module, the library's first
        assert_eq!(p.name_of(&vec_of_base), "base.Data.Vec");
        assert_eq!(p.reachable(app), vec![app, base]);
        assert_eq!(p.reachable(base), vec![base]);
        // strict deps: `other` is a library of the project but not declared by `app`, so it is
        // no prefix there, and the hint says why
        let own_other = ModuleRef {
            library: app,
            name: "other.X".into(),
        };
        assert_eq!(p.resolve(app, "other.X"), Ok(None));
        let hint = p
            .undeclared_hint(&own_other)
            .expect("other is a library app does not declare");
        let remedy = r#"add "other", with its folder, to "mounts" in p.json"#;
        assert!(hint.contains(remedy), "{hint}");
        assert_eq!(p.undeclared_hint(&vec_of_base), None);
        // what a prefix means is the importing library's declaration alone: from `base`, which
        // declares nothing, `app.Main` begins with no library in EVERY session
        assert_eq!(p.resolve(base, "app.Main"), Ok(None));
        // a library's own module is named by its name in full
        let main = ModuleRef {
            library: app,
            name: "Main".into(),
        };
        assert_eq!(p.resolve(app, "app.Main"), Ok(Some(main)));
        assert_eq!(p.resolve(app, "Main"), Ok(None));
        // a library's name alone is its root module's, whose file is `src/Lib.antt`
        for (name, library) in [("app", app), ("base", base)] {
            let root = ModuleRef {
                library,
                name: String::new(),
            };
            assert_eq!(p.resolve(app, name), Ok(Some(root.clone())));
            assert_eq!(p.name_of(&root), name);
            let src = p.libraries[library].src().expect("a library of files");
            assert_eq!(p.path_of(&root), Some(src.join("Lib.antt")));
            assert_eq!(p.usable_module(&root), Ok(()));
        }
        // the rest of the name is still a module name
        assert!(p.resolve(app, "base.Prim.X").is_err());
        assert!(p.resolve(app, "base.F.deriving").is_err());
        // a module whose first segment is the name of its own library is unusable, and so is one named like the
        // root's file; one named like another library is fine, a dependency too: it covers that library where it
        // is in scope, in the root's text
        for (lib, name, usable) in [
            (app, "Lib", false),
            (app, "Lib.Under", false),
            (app, "base.Shadow", true),
            (app, "app", false),
            (base, "base.Own", false),
            (base, "other.W", true),
            (base, "app.V", true),
            (app, "other.U", true),
            (app, "Base.Fine", true),
        ] {
            let m = ModuleRef {
                library: lib,
                name: name.into(),
            };
            assert_eq!(p.usable_module(&m).is_ok(), usable, "{name} in {lib}");
        }
        // reachability is transitive: a dependency's dependency is a prefix in the session too
        let q = of(&[("a", "s", &[1]), ("b", "t", &[2]), ("c", "u", &[])]);
        assert_eq!(q.reachable(0), vec![0, 1, 2]);
        // each library once, in the order in which the walk first meets it
        let diamond = of(&[
            ("a", "s", &[2, 1]),
            ("b", "t", &[3, 2]),
            ("c", "u", &[3]),
            ("d", "v", &[]),
        ]);
        assert_eq!(diamond.reachable(0), vec![0, 2, 1, 3]);
        assert_eq!(diamond.reachable(1), vec![1, 3, 2]);
        // a whole-project check takes dependencies first, whatever the file's order
        assert_eq!(q.check_order(), vec![2, 1, 0]);
        let r = of(&[
            ("b", "t", &[]),
            ("a", "s", &[0, 2]),
            ("c", "u", &[]),
            ("d", "v", &[]),
        ]);
        assert_eq!(r.check_order(), vec![0, 2, 3, 1]);
        let m = |name: &str| ModuleRef {
            library: 0,
            name: name.into(),
        };
        // a module of `a` may be spelled like `c`, which `a` reaches and does not declare
        assert_eq!(q.usable_module(&m("c.K")), Ok(()));
        // (and no path of `a` begins with `c`, the library or that module, but in the text of `a`'s root)
        assert_eq!(q.resolve(0, "c.K"), Ok(None));
        for (project, needle) in [
            (
                of(&[("a", "s", &[1]), ("b", "t", &[2]), ("c", "u", &[0])]),
                "cycle: a → b → c → a",
            ),
            (
                of(&[("a", "s", &[]), ("b", "s/sub", &[])]),
                "nested source roots",
            ),
            (
                of(&[("a", "s", &[]), ("b", "./s/", &[])]),
                "nested source roots",
            ),
            (
                of(&[("a", "s/x/..", &[]), ("b", "s", &[])]),
                "nested source roots",
            ),
            // (as text `s.x` sorts between the two that are nested)
            (
                of(&[("a", "s", &[]), ("c", "s.x", &[]), ("b", "s/sub", &[])]),
                "libraries \"a\" (s) and \"b\" (s/sub) have the same or nested source roots",
            ),
        ] {
            let e = project.held_together().unwrap_err();
            assert!(e.contains(needle), "{e}");
        }
        // a common prefix is not nesting
        let apart = of(&[("a", "s", &[]), ("b", "s2", &[])]);
        apart.held_together().expect("disjoint roots");
    }

    #[cfg(unix)]
    #[test]
    fn source_file_follows_the_look_snapshot() {
        use std::sync::atomic::{AtomicU64, Ordering};

        struct Temp(PathBuf);
        impl Drop for Temp {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }

        static NEXT: AtomicU64 = AtomicU64::new(0);
        let root = std::env::temp_dir().join(format!(
            "antt-e291-look-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::remove_dir_all(&root);
        let temp = Temp(root.clone());
        let src = temp.0.join("src");
        let sub = src.join("sub");
        std::fs::create_dir_all(&sub).expect("create src/sub");
        std::fs::write(sub.join("M.antt"), "").expect("write M.antt");
        std::fs::write(sub.join("Lib.antt"), "").expect("write Lib.antt");
        let beside = src.join("sub.antt");
        std::fs::write(&beside, "").expect("write sub.antt");
        let link = temp.0.join("a_link");
        std::os::unix::fs::symlink(&sub, &link).expect("create symlink");
        let symlink_ft = std::fs::symlink_metadata(&link)
            .expect("stat symlink")
            .file_type();

        let project = Project {
            file: temp.0.join(PROJECT_FILE),
            libraries: vec![Library::of_files("a", src.clone(), vec![])],
            native_extensions: Vec::new(),
            axioms: Vec::new(),
            mounts: Vec::new(),
            unread: Vec::new(),
        };

        let looked = Looked::noted();
        let hidden = src.join("Hidden.antt");
        std::os::unix::fs::symlink(&hidden, &hidden).expect("cyclic link");
        let probe = || {
            looked
                .a_file_of("a.Hidden", &project)
                .expect("source library")
        };
        let why = probe().expect_err("cannot resolve a cyclic link");
        assert!(
            why.contains("cannot inspect") && why.contains("Hidden.antt"),
            "{why}"
        );
        std::fs::remove_file(&hidden).expect("move the link away");
        assert_eq!(
            probe(),
            Err(why),
            "the first observation stands for this run"
        );
        assert!(looked.changed().iter().any(|(path, _)| path == &hidden));
        let next = Looked::for_a_run();
        assert_eq!(next.a_file_of("a.Hidden", &project), Some(Ok(false)));
        std::fs::write(&hidden, "").expect("add a module after the first lookup");
        assert_eq!(next.a_file_of("a.Hidden", &project), Some(Ok(false)));
        assert_eq!(
            Looked::for_a_run().a_file_of("a.Hidden", &project),
            Some(Ok(true))
        );

        // Case 1: look reports src/sub as a symlink even though disk has a real folder.
        let mut look_link = |p: &Path| {
            if p == sub {
                Ok(Some(Place {
                    kind: symlink_ft,
                    regular: false,
                }))
            } else {
                inspect(p)
            }
        };
        let why = project
            .source_file(
                &ModuleRef {
                    library: 0,
                    name: "sub.M".into(),
                },
                &mut look_link,
            )
            .expect_err("snapshot symlink should refuse")
            .message();
        assert!(why.contains("symbolic link"), "{why}");

        // Case 2: The sibling file remains visible when the directory is a link.
        assert_eq!(
            project
                .source_file(
                    &ModuleRef {
                        library: 0,
                        name: "sub".into(),
                    },
                    &mut look_link,
                )
                .err(),
            None
        );

        // Case 3: look reports src/sub.antt absent even though it exists on disk.
        let mut look_absent = |p: &Path| {
            if p == beside { Ok(None) } else { inspect(p) }
        };
        assert_eq!(
            project
                .source_file(
                    &ModuleRef {
                        library: 0,
                        name: "sub".into(),
                    },
                    &mut look_absent,
                )
                .err(),
            None
        );
    }
}
