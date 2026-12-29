// Copyright 2026 Anthropic PBC
// SPDX-License-Identifier: Apache-2.0

//! `axiom f : T`: a name with a checked type and no body. It has a status and a verdict of its own, with no flag; to
//! its users it is an abstract definition that nobody can unfold; every run lists the axioms of the modules that it reports and those that
//! each rests on, also where it took the module from the cache and opened nothing; and a check accepts only those that are named.

use crate::artifact::Validity;
use crate::hash::Map;
use crate::session::{
    AcceptedAxioms, Below, Cache, CheckOptions, Checked, CheckedFile, DeclReport, LibraryChecked,
    MemoryModules, Status, Verdict, check_file_with, check_modules, check_with,
};

const NAT: &str = "pub data ℕ : Type 0 where\n  zero : ℕ\n  suc : ℕ → ℕ\n\n";

fn check_under(src: &str, allow_holes: bool) -> Checked {
    let src = format!("{NAT}{src}");
    let mut checked = antt_terms::with_large_stack(move |stack| {
        check_file_with(
            &src,
            CheckOptions {
                allow_holes,
                ..CheckOptions::on(stack)
            },
        )
    });
    // (as if each were accepted: which are is the matter of the last part of this file)
    checked.not_accepted.clear();
    checked
}

fn check(src: &str) -> Checked {
    check_under(src, false)
}

fn decl<'c>(c: &'c Checked, name: &str) -> &'c DeclReport {
    (c.decls.iter().find(|d| d.name == name)).unwrap_or_else(|| panic!("no declaration `{name}`"))
}

fn listed(c: &Checked) -> Vec<String> {
    c.axioms().iter().map(|a| a.whole_name()).collect()
}

/// What a refused text says: its first error, wherever it stands.
fn refusal(src: &str) -> String {
    let c = check(src);
    assert!(!c.verdict().builds(), "it is accepted: {src}");
    assert!(listed(&c).is_empty(), "a refused axiom is listed: {src}");
    (c.stopped.iter())
        .chain(c.decls.iter().flat_map(|d| &d.errors))
        .map(|e| e.words().into_owned())
        .next()
        .unwrap_or_else(|| panic!("no error: {src}"))
}

/// With no flag: the axiom has its own status and no goal, its users are admitted, the verdict is its own, and the run lists it. What
/// rests on it says so at every remove, through an abstract definition's body too; what rests on none says none.
#[test]
fn an_axiom_has_a_status_a_verdict_and_a_place_on_the_list() {
    let c = check(
        "axiom a : ℕ\n\nb : ℕ\nb = a\n\nc : ℕ\nc = suc b\n\nfree : ℕ\nfree = zero\n\naxiom later : Id ℕ c c\n",
    );
    let a = decl(&c, "a");
    assert_eq!((a.status, a.status.name()), (Status::Axiom, "axiom"));
    assert!(a.assumed && a.goals.is_empty() && a.errors.is_empty() && !a.stands_in_with_holes());
    assert!(a.depends_on_axioms.is_empty(), "it does not list itself");
    for (name, rests_on) in [("b", vec!["a"]), ("c", vec!["a"]), ("free", vec![])] {
        let d = decl(&c, name);
        assert_eq!(d.status, Status::Admitted, "{name}: {:?}", d.errors);
        assert_eq!(d.depends_on_axioms, rests_on, "{name}");
        assert!(d.depends_on_holes.is_empty(), "{name}");
    }
    // (an axiom's type may rest on another)
    assert_eq!(decl(&c, "later").depends_on_axioms, ["a"]);
    assert_eq!(c.verdict(), Verdict::AcceptedWithAxioms);
    assert_eq!(c.verdict().name(), "accepted:with-axioms");
    assert!(c.verdict().builds() && !c.accepted());
    assert_eq!(c.hole_counts(), Default::default());
    assert_eq!(listed(&c).len(), 2);
    assert!(
        listed(&c)[0].ends_with("a") && listed(&c)[1].ends_with("later"),
        "{:?}",
        listed(&c)
    );
    // the kernel's own list says the same
    let trust = crate::session::trust_but_for_idle_axioms(&c.globals);
    assert_eq!(trust.assumed.len(), 2);
    assert!(!crate::session::kernel::is_clean(&trust));
}

/// A hole beside an axiom is refused as ever, and outranks it. Under the flag the verdict is the holes', and the two lists stay apart.
#[test]
fn a_hole_in_the_same_run_is_still_a_hole() {
    let src = "axiom a : ℕ\n\nh : ℕ\nh = ?\n\nboth : Id ℕ a h → ℕ\nboth p = a\n";
    let c = check(src);
    assert_eq!(decl(&c, "h").status, Status::HasHoles);
    assert_eq!(decl(&c, "both").status, Status::Skipped);
    assert_eq!(c.verdict(), Verdict::RejectedUser);
    assert_eq!(
        listed(&c).len(),
        1,
        "the list is whole whatever the verdict"
    );
    let c = check_under(src, true);
    assert_eq!(c.verdict(), Verdict::AcceptedWithHoles);
    assert!(decl(&c, "h").stands_in_with_holes() && !decl(&c, "a").stands_in_with_holes());
    assert_eq!(decl(&c, "both").depends_on_axioms, ["a"]);
    assert_eq!(decl(&c, "both").depends_on_holes, ["h"]);
    assert_eq!(listed(&c).len(), 1);
}

/// `accepted()` is the bare verdict, on each of the three types that have it: true exactly where the verdict is [`Verdict::Accepted`]. So a module with an
/// axiom, and under the flag one with a hole, build and are not `accepted()`.
#[test]
fn accepted_is_the_bare_verdict() {
    // (each module, its text, how a file uses it, and the verdict: the module's own, that of a library that holds it, and that of the file)
    let cases = [
        (
            "Plain",
            "pub data Two : Type 0 where\n  ff : Two\n  tt : Two\n",
            "from Plain use Two, ff\n\nt : Two\nt = ff\n",
            Verdict::Accepted,
        ),
        (
            "Axiom",
            "from Plain use Two\n\naxiom pub a : Two\n",
            "from Plain use Two\nfrom Axiom use a\n\nt : Two\nt = a\n",
            Verdict::AcceptedWithAxioms,
        ),
        (
            "Holed",
            "from Plain use Two\n\npub h : Two\nh = ?\n",
            "from Plain use Two\nfrom Holed use h\n\nt : Two\nt = h\n",
            Verdict::AcceptedWithHoles,
        ),
        (
            "Refused",
            "from Plain use Two\n\npub w : Two\nw = Two\n",
            "from Plain use Two\nfrom Refused use w\n\nt : Two\nt = w\n",
            Verdict::RejectedUser,
        ),
        // (items at column 5, and then a line at column 3)
        (
            "Stopped",
            "pub data T : Type 0 where\n    x : T\n  y : T\n",
            "from Stopped use T\n\nt : Type 0\nt = T\n",
            Verdict::RejectedUser,
        ),
    ];
    let texts = cases.map(|(name, text, ..)| (name, text));
    let with_holes = |opts: CheckOptions| CheckOptions {
        allow_holes: true,
        ..opts
    };
    for (name, _, file, verdict) in cases {
        let library = run_over(&texts, &[name], with_holes);
        let m = library.module(name).expect("reported");
        assert_eq!(m.verdict(), verdict, "{name}");
        assert_eq!(m.stopped.is_some(), name == "Stopped", "{name}");
        assert_eq!(m.accepted(), verdict == Verdict::Accepted, "{name}");
        assert_eq!(
            Verdict::of_file(&[], None, &library.modules),
            verdict,
            "{name}"
        );
        assert!(library.unusable.is_empty(), "{name}");
        assert_eq!(library.accepted(), verdict == Verdict::Accepted, "{name}");
        let map = Map::from_iter(texts.map(|(n, s)| (n.to_string(), s.to_string())));
        let c = antt_terms::with_large_stack(move |stack| {
            let opts = CheckOptions {
                axioms: AcceptedAxioms::Only(vec!["Axiom.a".to_string()]),
                ..with_holes(CheckOptions::on(stack))
            };
            check_with(file, "File", &mut MemoryModules(map), opts)
        });
        assert_eq!(c.verdict(), verdict, "a file over {name}");
        assert_eq!(c.accepted(), verdict == Verdict::Accepted, "{name}");
    }
}

/// The type stands on its own: with a hole or an open blank in it the declaration is no axiom, with the flag or without.
#[test]
fn a_hole_or_a_blank_in_the_type_makes_no_axiom() {
    for allow_holes in [false, true] {
        let c = check_under("axiom h : Id ℕ ? zero\n\naxiom u : ℕ → _\n", allow_holes);
        assert_eq!(decl(&c, "h").status, Status::HasHoles);
        assert_eq!(decl(&c, "u").status, Status::Unsolved);
        assert!(!decl(&c, "h").assumed && !decl(&c, "u").assumed);
        assert!(
            listed(&c).is_empty()
                && crate::session::trust_but_for_idle_axioms(&c.globals)
                    .assumed
                    .is_empty()
        );
        assert!(!c.verdict().builds());
    }
    let c = check("axiom u : (A : Type 0) → Id _ zero zero\n");
    assert_eq!(
        decl(&c, "u").status,
        Status::Axiom,
        "a blank that is determined is no open blank"
    );
}

/// Nothing unfolds it: it is equal to itself, at equal arguments, and to nothing else.
#[test]
fn an_axiom_is_a_rigid_head() {
    let c = check(
        "axiom f : ℕ → ℕ\n\nsame : Id ℕ (f zero) (f zero)\nsame = refl\n\nother : Id ℕ (f zero) (f (suc zero))\nother = refl\n\nvalue : Id ℕ (f zero) zero\nvalue = refl\n",
    );
    assert_eq!(decl(&c, "same").status, Status::Admitted);
    assert_eq!(decl(&c, "other").status, Status::Rejected);
    assert_eq!(decl(&c, "value").status, Status::Rejected);
    // on a line its name is idle, and a note says so
    let c = check("axiom f : ℕ → ℕ\n\ng : ℕ\nunfolding f\ng = f zero\n");
    assert_eq!(decl(&c, "g").status, Status::Admitted);
    let notes: Vec<&str> = decl(&c, "g")
        .notes
        .iter()
        .map(|(_, n)| n.as_str())
        .collect();
    assert!(
        notes
            .iter()
            .any(|n| n.contains("`f` is an axiom, which has no body")),
        "{notes:?}"
    );
}

/// Schematic levels, used at two levels; and the parameters of a `mod _` block, which lead its type.
#[test]
fn levels_and_blocks_are_a_definitions() {
    let c = check(
        "axiom pick {ℓ} : (A : Type ℓ) → A → A\n\nlow : ℕ\nlow = pick ℕ zero\n\nhigh : Type 0\nhigh = pick (Type 0) ℕ\n\nmod _ (n : ℕ) where\n  axiom inside : Id ℕ n n\n\n  uses : Id ℕ n n\n  uses = inside\n\nout : Id ℕ zero zero\nout = inside zero\n",
    );
    for name in ["low", "high", "uses", "out"] {
        assert_eq!(
            decl(&c, name).status,
            Status::Admitted,
            "{name}: {:?}",
            decl(&c, name).errors
        );
    }
    assert_eq!(decl(&c, "inside").status, Status::Axiom);
    assert_eq!(decl(&c, "out").depends_on_axioms, ["inside"]);
    assert_eq!(listed(&c).len(), 2);
}

/// To its users an axiom is an abstract definition that nobody unfolds: put a definition in its place, and each of them fares as before.
#[test]
fn a_definition_in_its_place_changes_no_user() {
    let users = "\nuse₁ : ℕ\nuse₁ = f (f zero)\n\nsame : Id ℕ (f zero) (f zero)\nsame = refl\n\napart : Id ℕ (f zero) zero\napart = refl\n\nsolved : Id ℕ (f _) (f zero)\nsolved = refl\n\nunder : {n : ℕ} → Id ℕ (f n) (f n) → ℕ\nunder p = zero\n";
    let statuses = |c: &Checked| -> Vec<(String, Status)> {
        (c.decls.iter().filter(|d| d.name != "f"))
            .map(|d| (d.name.clone(), d.status))
            .collect()
    };
    let axiom = check(&format!("axiom f : ℕ → ℕ\n{users}"));
    let defined = check(&format!("f : ℕ → ℕ\nf n = zero\n{users}"));
    assert_eq!(statuses(&axiom), statuses(&defined));
    assert_eq!(decl(&axiom, "same").status, Status::Admitted, "PREMISE");
    assert_eq!(decl(&axiom, "apart").status, Status::Rejected, "PREMISE");
}

/// In the list of `rw` or `simp` the bare name of a function that is no equation means "open its calls". An axiom has no body to open them by, so
/// it fares as an abstract definition does where that does not unfold: a note tells of it, unless the search for a side condition has made use of it. Where nothing was rewritten, that is the refusal.
#[test]
fn in_a_list_an_axioms_calls_cannot_be_opened() {
    let said = |c: &Checked, name: &str| -> (Status, String) {
        let d = decl(c, name);
        let words = d.errors.first().map(|e| e.words().into_owned());
        let note = || d.notes.first().map(|(_, note)| note.clone());
        (d.status, words.or_else(note).unwrap_or_default())
    };
    let users = "by-rw : Path ℕ (f zero) zero\nby-rw = rw (e, f) (λ _. zero)\n\nby-simp : Path ℕ (f zero) zero\nby-simp = simp (e, f) (λ _. zero)\n\nidle : Path ℕ zero zero\nidle = simp (e, f) (λ _. zero)\n";
    let axiom = check(&format!(
        "axiom f : ℕ → ℕ\n\naxiom e : Path ℕ (f zero) zero\n\n{users}"
    ));
    let defined = check(&format!(
        "f : ℕ → ℕ\nf n = zero\n\ne : Path ℕ (f zero) zero\nunfolding f\ne = λ _. zero\n\n{users}"
    ));
    for (name, verdict) in [
        ("by-rw", Status::Admitted),
        ("by-simp", Status::Admitted),
        ("idle", Status::Rejected),
    ] {
        let (status, told) = said(&axiom, name);
        assert_eq!(status, verdict, "{name}");
        assert!(
            told.contains("`f` is an axiom, which has no body, so its calls cannot be opened"),
            "{name}: {told}"
        );
        let (status, told) = said(&defined, name);
        assert_eq!(status, verdict, "PREMISE: {name}");
        assert!(
            told.contains("`f` does not unfold here, so its calls cannot be opened"),
            "PREMISE: {name}: {told}"
        );
    }
    // An axiom that proves a side condition is of use: one that takes no argument, as a given, and a function, as a rule for the search.
    let c = check(
        "axiom f : ℕ → ℕ\n\naxiom Pos : ℕ → Type 0\n\naxiom pos : Pos zero\n\naxiom all-pos : (n : ℕ) → Pos n\n\naxiom cond : (n : ℕ) → Pos n → Path ℕ (f n) n\n\ngiven-rw : Path ℕ (f zero) zero\ngiven-rw = rw (cond, pos) (λ _. zero)\n\ngiven-simp : Path ℕ (f zero) zero\ngiven-simp = simp (cond, pos) (λ _. zero)\n\nrule-rw : Path ℕ (f zero) zero\nrule-rw = rw (cond, all-pos) (λ _. zero)\n\nrule-simp : Path ℕ (f zero) zero\nrule-simp = simp (cond, all-pos) (λ _. zero)\n",
    );
    for (name, proof) in [
        ("given-rw", "pos"),
        ("given-simp", "pos"),
        ("rule-rw", "all-pos"),
        ("rule-simp", "all-pos"),
    ] {
        let d = decl(&c, name);
        assert_eq!(d.status, Status::Admitted, "{name}: {:?}", d.errors);
        for axiom in ["cond", proof] {
            assert!(
                d.depends_on_axioms.iter().any(|a| a == axiom),
                "{name} rests on {:?}, not on {axiom}",
                d.depends_on_axioms
            );
        }
    }
}

/// What has no meaning beside "no body", and where an axiom would hide in another declaration's report.
#[test]
fn what_an_axiom_does_not_take() {
    for (src, said) in [
        (
            "axiom f : ℕ\nf = zero\n",
            "`f` is an axiom: it has a type and no clauses",
        ),
        (
            "abbrev axiom f : ℕ\n",
            "an axiom has no body, so `abbrev` has nothing to speak of",
        ),
        (
            "unfoldable axiom f : ℕ\n",
            "an axiom has no body, so `unfoldable` has nothing to speak of",
        ),
        ("pub axiom f : ℕ\n", "the marks are written in the order"),
        ("axiom axiom f : ℕ\n", "`axiom` is written once"),
        (
            "g : ℕ\ng = zero\n\naxiom f : ℕ\nunfolding g\n",
            "there is nothing for an `unfolding` line to unfold in",
        ),
        (
            "axiom data D : Type 0 where\n  d : D\n",
            "`axiom` stands in front of a signature",
        ),
        (
            "axiom mutual\n  f : ℕ\n  f = zero\n",
            "`axiom` stands in front of a signature",
        ),
        (
            "mutual\n  axiom f : ℕ\n\n  g : ℕ\n  g = zero\n",
            "is no member of a `mutual` block",
        ),
        (
            "g : ℕ\ng = h\n  where\n    axiom h : ℕ\n",
            "`axiom` cannot appear in a `where` block",
        ),
        (
            "axiom l : (i : 𝕀) → ℕ\n",
            "is a pretype, which is in no universe",
        ),
        ("axiom s : ℕ [ ]\n", "is a pretype, which is in no universe"),
        (
            "mod _ (i : 𝕀) where\n  axiom l : ℕ\n",
            "is a pretype, which is in no universe",
        ),
        ("axiom i : 𝕀\n", "a signature must be a type"),
        ("f : ℕ\n", "`f` is declared but not defined"),
    ] {
        let told = refusal(src);
        assert!(
            told.contains(said),
            "{src}\n  said: {told}\n  wanted: {said}"
        );
    }
    // (a path is a type)
    let c = check("axiom p : (i : 𝕀) → ℕ [ i = 0 ↦ zero | i = 1 ↦ zero ]\n");
    assert_eq!(
        decl(&c, "p").status,
        Status::Axiom,
        "{:?}",
        decl(&c, "p").errors
    );
}

/// Built again through the surface builder, group by group, with records and without, a text with axioms gets the reports that the text gets.
#[test]
fn the_builder_says_what_the_text_says() {
    let src = format!(
        "{NAT}axiom pub a : ℕ\n\nmod _ (n : ℕ) where\n  axiom c : Id ℕ n a\n\nuses : ℕ\nuses = suc a\n"
    );
    let stack = antt_terms::StackBudget::UNLIMITED;
    let path = std::path::Path::new("Main.antt");
    let (rebuilt, driven) = super::entry::replayed_through_the_builder(path, &src, stack, None);
    assert!(driven && rebuilt == 4, "{rebuilt} groups were built again");
}

/// The word is reserved, and is escaped as any reserved word is.
#[test]
fn the_word_is_reserved() {
    // (where a finished text uses the word as a name, each place is told how to write it)
    for src in [
        "axiom : ℕ\naxiom = zero\n",
        "data D : Type 0 where\n  axiom : D\n",
        "record R : Type 0 where\n  axiom : ℕ\n",
        "f : ℕ → ℕ\nf axiom = zero\n",
        "g : ℕ\ng = axiom\n",
        "g : ℕ\ng = suc axiom\n",
        "h : (axiom : ℕ) → ℕ\nh x = x\n",
        "l : ℕ\nl = let axiom = zero in zero\n",
    ] {
        let told = refusal(src);
        assert!(
            told.contains("reserved word") && told.contains("`«axiom»`"),
            "{src}\n  {told}"
        );
    }
    // escaped, it is the name that it was
    let c = check(
        "«axiom» : ℕ\n«axiom» = zero\n\ndata D : Type 0 where\n  d : D\n\nrecord R : Type 0 where\n  «axiom» : D\n\nk : ℕ → ℕ\nk «axiom» = «axiom»\n\nu : ℕ\nu = «axiom»\n",
    );
    assert_eq!(c.verdict(), Verdict::Accepted, "{:?}", c.stopped);
    assert!(c.globals.lookup(&c.kernel_name("axiom")).is_some());
}

/// A run ends by holding its rows to the kernel: an entry with no body of which no row tells is a panic, in every build.
#[test]
fn a_row_that_does_not_tell_is_a_panic() {
    let mut c = check("axiom a : ℕ\n");
    let rows = |c: &Checked| vec![(c.kernel_name(""), c.decls.clone())];
    let held = |rows: &[(String, Vec<DeclReport>)], c: &Checked| {
        let rows = rows.iter().map(|(p, d)| (p.clone(), d.as_slice()));
        crate::session::hold_the_rows_to_the_kernel(&c.globals, 0, rows);
    };
    held(&rows(&c), &c);
    c.decls.iter_mut().for_each(|d| d.assumed = false);
    let said = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| held(&rows(&c), &c)));
    let said = *said
        .expect_err("it panics")
        .downcast::<String>()
        .expect("words");
    assert!(
        said.contains("with no body, and no report of this run says"),
        "{said}"
    );
}

// ------------------------------------------------------------------------------------------------ the cache

const LOW: &str = "pub data Two : Type 0 where\n  ff : Two\n  tt : Two\n\naxiom pub a : Two\n\npub proved : Two\nproved = tt\n\nmod _ (t : Two) where\n  axiom pub within : Id Two t t\n";
const MID: &str = "from Low use Two, a\n\npub b : Two\nb = a\n";
const BY_A_PATH: &str = "pub c : Low.Two\nc = Low.a\n";
const TOP: &str = "from Mid use b\nfrom Low use Two\n\npub d : Two\nd = b\n";
const ALL: [&str; 4] = ["Low", "Mid", "ByAPath", "Top"];

pub(super) struct Room(pub(super) std::path::PathBuf);

impl Room {
    pub(super) fn new(tag: &str) -> Room {
        let root = std::env::temp_dir().join(format!("antt-axioms-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        Room(root)
    }
}

impl Drop for Room {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

pub(super) fn run_over(
    texts: &[(&str, &str)],
    roots: &[&str],
    under: impl FnOnce(CheckOptions) -> CheckOptions + Send + 'static,
) -> LibraryChecked {
    let map: Map<String, String> = (texts.iter())
        .map(|(n, s)| (n.to_string(), s.to_string()))
        .collect();
    let roots: Vec<String> = roots.iter().map(|r| r.to_string()).collect();
    // (every axiom of the texts is accepted, unless `under` says otherwise)
    let axioms = (texts.iter()).flat_map(|(module, text)| {
        let declared = text.lines().filter_map(|line| {
            let rest = line.trim_start().strip_prefix("axiom ")?;
            rest.split(' ').find(|word| *word != "pub")
        });
        declared.map(move |name| format!("{module}.{name}"))
    });
    let axioms = AcceptedAxioms::Only(axioms.collect());
    antt_terms::with_large_stack(move |stack| {
        let opts = CheckOptions {
            axioms,
            ..CheckOptions::on(stack)
        };
        check_modules(&roots, &mut MemoryModules(map), under(opts)).expect("the session opens")
    })
}

fn texts() -> [(&'static str, &'static str); 4] {
    [
        ("Low", LOW),
        ("Mid", MID),
        ("ByAPath", BY_A_PATH),
        ("Top", TOP),
    ]
}

pub(super) fn over(
    dir: std::path::PathBuf,
    session_wanted: bool,
) -> impl FnOnce(CheckOptions) -> CheckOptions + Send {
    move |opts| CheckOptions {
        cache: Some(Cache { dir, threads: 0 }),
        session_wanted,
        ..opts
    }
}

/// What a caller goes by: the run's verdict, each module's, and the list.
fn said(c: &LibraryChecked) -> (Verdict, Vec<(String, Verdict)>, Vec<String>) {
    (
        Verdict::of_file(&[], None, &c.modules),
        (c.modules.iter().map(|m| (m.name.clone(), m.verdict()))).collect(),
        c.axioms().iter().map(|a| a.whole_name()).collect(),
    )
}

/// How many modules the run took from the cache and did not open: it left their files unopened, or did not visit them at all, because they stand as judged (`crate::judged`).
fn unopened(c: &LibraryChecked) -> usize {
    (c.modules.iter())
        .filter(|m| matches!(m.checked_file, CheckedFile::Held(how) if how.unopened()))
        .count()
}

/// THE test of the list. A second run elaborates nothing and opens nothing, and its verdict and its list are the first run's; so are those of a run
/// that loads everything, of a run with no cache, and of a run that finds the files in a directory below. A module that reaches the axiom by
/// a path alone is among them.
#[test]
fn a_warm_run_that_opens_nothing_has_the_cold_runs_verdict_and_list() {
    let room = Room::new("warm");
    let cold = run_over(&texts(), &ALL, over(room.0.join("c"), false));
    let first = said(&cold);
    assert_eq!(first.0, Verdict::AcceptedWithAxioms);
    assert_eq!(first.2, ["Low.a", "Low.within"]);
    let of = |m: &str| first.1.iter().find(|(n, _)| n == m).expect("reported").1;
    assert_eq!(of("Low"), Verdict::AcceptedWithAxioms);
    // (each rests on `Low.a`)
    assert_eq!(
        [of("Mid"), of("ByAPath"), of("Top")],
        [Verdict::AcceptedWithAxioms; 3]
    );
    let rests = |c: &LibraryChecked, m: &str, d: &str| {
        let m = c.module(m).expect("reported");
        (m.decls.iter().find(|r| r.name == d)).map(|r| r.depends_on_axioms.clone())
    };
    for (m, d) in [("Mid", "b"), ("ByAPath", "c"), ("Top", "d")] {
        assert_eq!(rests(&cold, m, d), Some(vec!["Low.a".to_string()]), "{m}");
    }
    // (with the record of what was judged, by which all stand, `Low` with its axioms too; and without it, where each file is judged and left unopened)
    for with_the_record in [true, false] {
        if !with_the_record {
            super::without_the_record(&room.0.join("c"));
        }
        let warm = run_over(&texts(), &ALL, over(room.0.join("c"), false));
        assert_eq!(unopened(&warm), 4, "PREMISE: nothing is opened");
        let stand = |m: &&crate::session::ModuleReport| {
            m.checked_file == CheckedFile::Held(Validity::StandsAsJudged)
        };
        let standing = warm.modules.iter().filter(stand).count();
        assert_eq!(standing, if with_the_record { 4 } else { 0 }, "PREMISE");
        assert!(
            warm.globals.lookup("Low.a").is_none()
                && crate::session::trust_but_for_idle_axioms(&warm.globals)
                    .assumed
                    .is_empty()
        );
        assert_eq!(said(&warm), first);
    }
    let loaded = run_over(&texts(), &ALL, over(room.0.join("c"), true));
    assert!(
        unopened(&loaded) == 0 && loaded.globals.lookup("Low.a").is_some(),
        "PREMISE"
    );
    assert_eq!(said(&loaded), first);
    assert_eq!(
        crate::session::trust_but_for_idle_axioms(&loaded.globals)
            .assumed
            .len(),
        2
    );
    assert_eq!(said(&run_over(&texts(), &ALL, |o| o)), first);
    // from below, as a host's copied files are
    let below = Below {
        dir: room.0.join("c"),
        modules: Default::default(),
        under: vec![String::new()],
        archive: None,
    };
    let own = room.0.join("own");
    let lower = run_over(&texts(), &ALL, move |opts| CheckOptions {
        cache_below: vec![below],
        ..over(own, false)(opts)
    });
    assert_eq!(unopened(&lower), 4, "PREMISE: nothing is opened");
    assert_eq!(said(&lower), first);
    // a run that is asked for the top alone reports what it reaches, and lists the same
    let top = run_over(&texts(), &["Top"], over(room.0.join("c"), false));
    assert_eq!((said(&top).0, said(&top).2), (first.0, first.2.clone()));
    assert_eq!(rested_on(&top), ["Low.a"]);
}

fn rested_on(c: &LibraryChecked) -> Vec<String> {
    (c.axioms_rested_on().iter().map(|a| a.whole_name())).collect()
}

/// What each module rests on, and what each of its axioms rests on, is the same on every road: made from source, left unopened, standing as judged, opened
/// late, loaded, with `--allow-holes` and without. A check counts what the modules that it was asked for rest on: `Free` imports `Mid` and rests on nothing.
#[test]
fn what_a_module_rests_on_is_the_same_on_every_road() {
    let texts = |top| {
        [
            ("Low", "axiom pub T : Type 0\n\naxiom pub idle : Type 0\n"),
            (
                "Mid",
                "axiom pub t : Low.T\n\npub data One : Type 0 where\n  it : One\n\npub n : One\nn = it\n\npub data D : Type 0 where\n  d : Low.T → D\n",
            ),
            ("Free", "pub m : Mid.One\nm = Mid.n\n"),
            ("Top", top),
        ]
    };
    let top = "pub u : Low.T\nu = Mid.t\n";
    let edited = "pub u : Low.T\nu = Mid.t\n\npub v : Low.T\nv = u\n";
    let told = |c: &LibraryChecked| -> Vec<String> {
        let of = |m: &crate::session::ModuleReport| {
            let rows = m.decls.iter().filter(|d| d.status == Status::Axiom);
            let rows: Vec<_> = rows.map(|d| (&d.name, &d.depends_on_axioms)).collect();
            let rests_on: Vec<_> = m.rests_on.iter().map(|a| a.whole_name()).collect();
            format!("{} {rests_on:?} {rows:?}", m.name)
        };
        c.modules.iter().map(of).collect()
    };
    let wanted = [
        r#"Low [] [("T", []), ("idle", [])]"#,
        r#"Mid ["Low.T"] [("t", ["Low.T"])]"#,
        r#"Free [] []"#,
        r#"Top ["Low.T", "Mid.t"] []"#,
    ];
    for allow_holes in [false, true] {
        let room = Room::new(&format!("roads-{allow_holes}"));
        let run = |top, roots: &[&str], session_wanted| {
            let over = over(room.0.join("c"), session_wanted);
            run_over(&texts(top), roots, move |opts| CheckOptions {
                allow_holes,
                ..over(opts)
            })
        };
        let all = ["Low", "Mid", "Free", "Top"];
        assert_eq!(told(&run(top, &all, false)), wanted, "from source");
        let again = run(top, &all, false);
        let how: Vec<_> = (again.modules.iter())
            .map(|m| (&m.origin, &m.checked_file))
            .collect();
        assert_eq!(unopened(&again), 4, "PREMISE: nothing is opened: {how:?}");
        let stands = CheckedFile::Held(Validity::StandsAsJudged);
        assert!(
            allow_holes || again.modules.iter().all(|m| m.checked_file == stands),
            "PREMISE: without the flag all stand"
        );
        assert_eq!(told(&again), wanted, "standing, or left unopened");
        super::without_the_record(&room.0.join("c"));
        assert_eq!(told(&run(top, &all, false)), wanted, "left unopened");
        let late = run(edited, &all, false);
        assert!(late.globals.lookup("Mid.t").is_some(), "PREMISE");
        assert_eq!(told(&late), wanted, "opened late");
        assert_eq!(told(&run(edited, &all, true)), wanted, "loaded");
        assert_eq!(rested_on(&late), ["Low.T", "Low.idle", "Mid.t"]);
        for session_wanted in [false, true] {
            let free = run(edited, &["Free"], session_wanted);
            assert!(free.accepted() && rested_on(&free).is_empty());
            assert_eq!(free.axioms().len(), 3);
            let top = run(edited, &["Top"], session_wanted);
            assert!(!top.accepted());
            assert_eq!(rested_on(&top), ["Low.T", "Mid.t"]);
        }
    }
}

/// A body two modules down takes up an axiom and drops it again. The files above follow, where they are judged apart from the session and where they are
/// judged in it (for a caller that wants the session).
#[test]
fn a_file_follows_a_body_below_it_however_it_is_judged() {
    for session_wanted in [false, true] {
        let room = Room::new(&format!("follows-{session_wanted}"));
        for (body, rests_on) in [("proved", &[][..]), ("a", &["Low.a"]), ("proved", &[])] {
            let mid = format!("from Low use Two\n\npub b : Two\nb = Low.{body}\n");
            let above = "pub e : Low.Two\ne = Top.d\n";
            let texts = [("Low", LOW), ("Mid", &mid), ("Top", TOP), ("Above", above)];
            let c = run_over(&texts, &["Above"], over(room.0.join("c"), session_wanted));
            assert_eq!(rested_on(&c), rests_on, "{body}, {session_wanted}");
        }
    }
}

/// An edit above the axiom's module: its file, left unopened at its turn, is opened when the edited module needs it, the check does not start
/// over, and what is elaborated names the axiom that it rests on.
#[test]
fn a_file_that_is_opened_late_brings_its_axioms() {
    let room = Room::new("late");
    let first = said(&run_over(&texts(), &ALL, over(room.0.join("c"), false)));
    let mut edited = texts();
    edited[3].1 = "from Mid use b\nfrom Low use Two\n\npub d : Two\nd = b\n\npub e : Two\ne = d\n";
    let c = run_over(&edited, &ALL, over(room.0.join("c"), false));
    assert!(c.first_attempt.is_none(), "it started over");
    assert!(
        c.globals.lookup("Low.a").is_some(),
        "PREMISE: Low is opened"
    );
    assert_eq!((said(&c).0, said(&c).2), (first.0, first.2));
    let top = c.module("Top").expect("reported");
    let e = top
        .decls
        .iter()
        .find(|d| d.name == "e")
        .expect("elaborated");
    assert_eq!(
        (e.status, &e.depends_on_axioms[..]),
        (Status::Admitted, &["Low.a".to_string()][..])
    );
}

/// An edit beside the axiom, in its own module: the axiom comes from its record, as an axiom.
#[test]
fn an_axioms_record_brings_an_axiom() {
    let room = Room::new("record");
    run_over(&texts(), &ALL, over(room.0.join("c"), false));
    let low = LOW.replace("proved = tt", "proved = ff");
    let mut edited = texts();
    edited[0].1 = &low;
    let c = run_over(&edited, &ALL, over(room.0.join("c"), false));
    let a = c.module("Low").expect("reported");
    let a = a.decls.iter().find(|d| d.name == "a").expect("a row");
    assert!(a.reused, "PREMISE: installed from its record");
    assert!(a.status == Status::Axiom && a.assumed);
    assert_eq!(said(&c).2, ["Low.a", "Low.within"]);
}

/// A definition turns into an axiom at the same type, and back. The axiom's own module is elaborated anew, so the list follows, whatever of
/// the files above is kept.
#[test]
fn a_definition_that_turns_into_an_axiom_is_listed() {
    let room = Room::new("turns");
    let proved = LOW.replace("axiom pub a : Two\n", "pub a : Two\na = ff\n");
    let mut before = texts();
    before[0].1 = &proved;
    let c = run_over(&before, &ALL, over(room.0.join("c"), false));
    assert_eq!(said(&c).2, ["Low.within"]);
    let c = run_over(&texts(), &ALL, over(room.0.join("c"), false));
    assert_eq!(said(&c).2, ["Low.a", "Low.within"]);
    assert_eq!(said(&c), said(&run_over(&texts(), &ALL, |o| o)));
    let c = run_over(&before, &ALL, over(room.0.join("c"), false));
    assert_eq!(said(&c).2, ["Low.within"]);
}

/// A file whose line tells of fewer axioms than its body holds. Whoever opens it refuses the whole body, elaborates the module, and lists all.
#[test]
fn a_line_that_tells_too_little_is_refused_by_whoever_opens_the_file() {
    let room = Room::new("line");
    let dir = room.0.join("c");
    let first = said(&run_over(&texts(), &ALL, over(dir.clone(), true)));
    let path = (Cache {
        dir: dir.clone(),
        threads: 0,
    })
    .path_of("Low");
    let bytes = std::fs::read(&path).expect("Low's file");
    let at = (bytes.windows(11).position(|w| w == b"--@ axioms ")).expect("the line");
    let end = at
        + bytes[at..]
            .iter()
            .position(|&b| b == b'\n')
            .expect("its end");
    let spoiled = [&bytes[..at], &b"--@ axioms []"[..], &bytes[end..]].concat();
    let spoiled = crate::artifact::resealed(&spoiled).expect("sealed again");
    std::fs::write(&path, spoiled).expect("written");
    let c = run_over(&texts(), &ALL, over(dir, true));
    let low = c.module("Low").expect("reported");
    assert!(
        low.origin.kernel_checked(),
        "it was taken: {:?}",
        low.checked_file
    );
    assert_eq!(said(&c), first);
}

/// A file in which a row of something else than a definition with no body says that it is an axiom. The load is refused part-way, as for any
/// other fault in a row: that run accepts nothing of the module and calls it a bug in antt, a marker takes the file's place, and the next run
/// elaborates the module and says what the first said.
#[test]
fn a_row_that_wrongly_says_that_it_is_an_axiom_is_refused() {
    let room = Room::new("row");
    let dir = room.0.join("c");
    let first = said(&run_over(&texts(), &ALL, over(dir.clone(), true)));
    let path = (Cache {
        dir: dir.clone(),
        threads: 0,
    })
    .path_of("Low");
    let bytes = std::fs::read(&path).expect("Low's file");
    let (was, now) = (&b"\"axiom\":false"[..], &b"\"axiom\":true "[..]);
    let at = (bytes.windows(was.len()).position(|w| w == was)).expect("a row that is no axiom");
    let spoiled = [&bytes[..at], now, &bytes[at + was.len()..]].concat();
    let spoiled = crate::artifact::resealed(&spoiled).expect("sealed again");
    std::fs::write(&path, spoiled).expect("written");
    let c = run_over(&texts(), &ALL, over(dir.clone(), true));
    let low = c.module("Low").expect("reported");
    assert_eq!(low.verdict(), Verdict::RejectedElaboratorBug);
    assert!(
        format!("{:?}", low.checked_file).contains("says that it is an axiom"),
        "{:?}",
        low.checked_file
    );
    assert_eq!(said(&run_over(&texts(), &ALL, over(dir, true))), first);
}

/// A planted fault: the writer is handed an empty axioms line. It reads its bytes back, finds an entry with no body that no line states, and
/// returns nothing: no such file is ever written, so no later run can leave it unopened and list too little.
#[test]
fn a_writer_that_drops_the_line_writes_no_file() {
    let room = Room::new("writer");
    let dir = room.0.join("c");
    let first = said(&run_over(&texts(), &ALL, |o| o));
    let planted = over(dir.clone(), false);
    let c = run_over(&texts(), &ALL, move |opts| {
        crate::session::THE_AXIOMS_LINE_IS_DROPPED.set(true);
        planted(opts)
    });
    assert_eq!(said(&c), first);
    let told: Vec<String> = (c.all_caught().iter())
        .map(|(m, caught)| format!("{m}: {}", caught.what))
        .collect();
    assert!(
        told.iter()
            .any(|t| t.starts_with("Low: ") && t.contains("definition(s) with no body")),
        "{told:?}"
    );
    let warm = run_over(&texts(), &ALL, over(dir, false));
    let low = warm.module("Low").expect("reported");
    assert!(
        low.origin.kernel_checked(),
        "a file of Low was taken: {:?}",
        low.checked_file
    );
    assert_eq!(said(&warm), first);
}

/// An axiom with a note has one row from the cache, as it has from its text: its notes stand on the axioms line, and not on the notes line too.
#[test]
fn an_axiom_with_a_note_comes_back_once() {
    let room = Room::new("note");
    let low = "pub data Two : Type 0 where\n  ff : Two\n\nabbrev s : Type 0\ns = Two\n\naxiom pub t : unfold s in Two\n";
    let rows = |c: &LibraryChecked| {
        let m = c.module("Low").expect("reported");
        let noted: Vec<String> = match &m.origin {
            crate::session::ModuleOrigin::Artifact { notes, .. } => {
                notes.iter().map(|n| n.name.clone()).collect()
            }
            _ => Vec::new(),
        };
        let t = m.decls.iter().filter(|d| d.name == "t");
        (
            t.map(|d| (d.status, d.notes.clone())).collect::<Vec<_>>(),
            noted,
        )
    };
    let cold = rows(&run_over(
        &[("Low", low)],
        &["Low"],
        over(room.0.join("c"), true),
    ));
    assert!(
        cold.0.len() == 1 && !cold.0[0].1.is_empty(),
        "PREMISE: it has a note: {cold:?}"
    );
    let warm = rows(&run_over(
        &[("Low", low)],
        &["Low"],
        over(room.0.join("c"), true),
    ));
    assert_eq!(warm.0, cold.0);
    assert!(!warm.1.contains(&"t".to_string()), "{warm:?}");
}

// ------------------------------------------------------------------------------------------------ a plug-in's module

/// A plug-in whose module `G.Given` is filled with one axiom, `given : Type 1`, by [`crate::build::Group::axiom`].
struct Assumes;

impl crate::plugin::Plugin for Assumes {
    fn root(&self) -> &str {
        "G"
    }
    fn describe(&self) -> String {
        "a plug-in that fills a module with an axiom".into()
    }
    fn children(&self, name: &str) -> Option<Vec<crate::session::Child>> {
        let given = crate::session::Child {
            name: "Given".into(),
            public: true,
        };
        Some(if name == "G" { vec![given] } else { Vec::new() })
    }
    fn module(&self, name: &str) -> Result<crate::plugin::PluginModule, String> {
        if name != "G.Given" {
            return Err(format!("no module `{name}`"));
        }
        let text = crate::plugin::Stretch::at_the_margin("given", crate::span::Handle(0));
        Ok(crate::plugin::PluginModule {
            built: Some(crate::plugin::BuiltModule {
                stretches: vec![text],
                uses: Vec::new(),
                imports: Vec::new(),
                ..crate::plugin::BuiltModule::default()
            }),
            syntax: Vec::new(),
            identity: String::new(),
            keeps_its_imports: false,
        })
    }
    fn build(
        &self,
        _: &crate::plugin::Bracket<'_>,
        _: &mut crate::plugin::Scope<'_, '_, '_>,
    ) -> Result<crate::build::Node, crate::plugin::Refusal> {
        unreachable!("no module has syntax")
    }
    fn format(
        &self,
        _: &crate::plugin::Bracket<'_>,
        _: &mut crate::fmt::FmtScope<'_>,
    ) -> Result<String, crate::plugin::Refusal> {
        unreachable!("no module has syntax")
    }
    fn fill<'t>(
        &self,
        _: &str,
        mut m: crate::plugin::Filling<'_, 't>,
        mut names: crate::names::NameTable<'_, 't>,
    ) -> Result<(), crate::plugin::Refusal> {
        let at = crate::span::Span::new(0, 5);
        let mut g = m.builder().group(&[], &[]);
        let ty = g.universe(crate::build::Level::num(1), at);
        let given = names.name(&super::nm(m.written(0)), at)?;
        m.submit(&names, &g.axiom(given, ty).expect("closes"));
        Ok(())
    }
}

/// The road that a host takes: a plug-in fills a module with an axiom, and a text reaches it by a path alone. The axiom is listed by its whole name, cold,
/// and warm where nothing is opened.
#[test]
fn an_axiom_that_a_plug_in_submits_is_listed_cold_and_warm() {
    let room = Room::new("fill");
    let run = |dir: std::path::PathBuf| {
        antt_terms::with_large_stack(move |stack| {
            let texts = [("User", "pub u : Type 1\nu = G.Given.given\n")];
            let texts = texts.map(|(n, s)| (n.to_string(), s.to_string()));
            let plugins =
                crate::plugin::Plugins::new(vec![std::sync::Arc::new(Assumes)]).expect("one");
            let inner = Box::new(MemoryModules(Map::from_iter(texts)));
            let mut resolve =
                crate::plugin::WithPlugins::new(inner, plugins).expect("each root is a library");
            let opts = CheckOptions {
                axioms: AcceptedAxioms::Only(vec!["G.Given.given".to_string()]),
                ..over(dir, false)(CheckOptions::on(stack))
            };
            check_modules(&["User".to_string()], &mut resolve, opts).expect("the session opens")
        })
    };
    let cold = run(room.0.join("c"));
    assert_eq!(
        said(&cold).0,
        Verdict::AcceptedWithAxioms,
        "{:?}",
        said(&cold)
    );
    assert_eq!(said(&cold).2, ["G.Given.given"]);
    let user = cold.module("User").expect("reported");
    assert_eq!(user.decls[0].depends_on_axioms, ["G.Given.given"]);
    // (with the record of what was judged, and without it)
    for with_the_record in [true, false] {
        if !with_the_record {
            super::without_the_record(&room.0.join("c"));
        }
        let warm = run(room.0.join("c"));
        assert_eq!(
            unopened(&warm),
            warm.modules.len(),
            "PREMISE: nothing is opened"
        );
        assert!(
            crate::session::trust_but_for_idle_axioms(&warm.globals)
                .assumed
                .is_empty(),
            "PREMISE"
        );
        assert_eq!(said(&warm), said(&cold));
    }
}

/// A plug-in whose module `G.Given` is filled with an axiom, then `n` definitions `dK : Type 1 = Type 0`, then `user : Type 1 = given`, each a group of its
/// own, all at one place: as a host fills a generated module.
struct Many {
    n: usize,
}

impl crate::plugin::Plugin for Many {
    fn root(&self) -> &str {
        "G"
    }
    fn describe(&self) -> String {
        "a plug-in that fills a module with many definitions at one place".into()
    }
    fn children(&self, name: &str) -> Option<Vec<crate::session::Child>> {
        let given = crate::session::Child {
            name: "Given".into(),
            public: true,
        };
        Some(if name == "G" { vec![given] } else { Vec::new() })
    }
    fn module(&self, name: &str) -> Result<crate::plugin::PluginModule, String> {
        if name != "G.Given" {
            return Err(format!("no module `{name}`"));
        }
        let text = crate::plugin::Stretch::at_the_margin("given", crate::span::Handle(0));
        Ok(crate::plugin::PluginModule {
            built: Some(crate::plugin::BuiltModule {
                stretches: vec![text],
                uses: Vec::new(),
                imports: Vec::new(),
                ..crate::plugin::BuiltModule::default()
            }),
            syntax: Vec::new(),
            identity: String::new(),
            keeps_its_imports: false,
        })
    }
    fn build(
        &self,
        _: &crate::plugin::Bracket<'_>,
        _: &mut crate::plugin::Scope<'_, '_, '_>,
    ) -> Result<crate::build::Node, crate::plugin::Refusal> {
        unreachable!("no module has syntax")
    }
    fn format(
        &self,
        _: &crate::plugin::Bracket<'_>,
        _: &mut crate::fmt::FmtScope<'_>,
    ) -> Result<String, crate::plugin::Refusal> {
        unreachable!("no module has syntax")
    }
    fn fill<'t>(
        &self,
        _: &str,
        mut m: crate::plugin::Filling<'_, 't>,
        mut names: crate::names::NameTable<'_, 't>,
    ) -> Result<(), crate::plugin::Refusal> {
        let at = crate::span::Span::new(0, 5);
        let mut g = m.builder().group(&[], &[]);
        let ty = g.universe(crate::build::Level::num(1), at);
        let given = names.name(&super::nm(m.written(0)), at)?;
        let given = m
            .submit(&names, &g.axiom(given, ty).expect("closes"))
            .minted[0]
            .1;
        for k in 0..self.n {
            let mut g = m.builder().group(&[], &[]);
            let ty = g.universe(crate::build::Level::num(1), at);
            let body = g.universe(crate::build::Level::num(0), at);
            g.clause(crate::build::Lhs::Alias, body, Vec::new(), at);
            let name = names.given(&super::nm(&format!("d{k}")), "a test's plug-in", at)?;
            m.submit(&names, &g.function(name, ty).expect("closes"));
        }
        let mut g = m.builder().group(&[], &[]);
        let ty = g.universe(crate::build::Level::num(1), at);
        let body = g.global(given, at);
        g.clause(crate::build::Lhs::Alias, body, Vec::new(), at);
        let name = names.given(&super::nm("user"), "a test's plug-in", at)?;
        m.submit(&names, &g.function(name, ty).expect("closes"));
        Ok(())
    }
}

/// A host's session settles after every group what the group's declarations rest on, once it holds a definition with no body. That costs what the group
/// entered, and no walk over the session's rows: else a module of n groups costs n times the table.
#[test]
fn what_a_filled_module_rests_on_is_settled_from_each_groups_own_rows() {
    const N: usize = 300;
    let c = antt_terms::with_large_stack(move |stack| {
        let plugins =
            crate::plugin::Plugins::new(vec![std::sync::Arc::new(Many { n: N })]).expect("one");
        let inner = Box::new(MemoryModules(Map::default()));
        let mut resolve =
            crate::plugin::WithPlugins::new(inner, plugins).expect("each root is a library");
        check_modules(
            &["G.Given".to_string()],
            &mut resolve,
            CheckOptions::on(stack),
        )
        .expect("the session opens")
    });
    let m = c.module("G.Given").expect("reported");
    assert!(m.stopped.is_none());
    let admitted = |d: &&DeclReport| d.status == Status::Admitted && d.depends_on_axioms.is_empty();
    assert_eq!(
        (m.decls.len(), m.decls.iter().filter(admitted).count()),
        (N + 2, N)
    );
    let user = m.decls.last().expect("the last group's");
    assert_eq!(
        (&*user.name, user.status, &user.depends_on_axioms[..]),
        ("user", Status::Admitted, &["given".to_string()][..])
    );
    // (room for a few walks over the whole table)
    let (walked, rows) = (c.table.rows_walked_by_place.get(), c.table.len() as u64);
    assert!(
        rows > N as u64 && walked < 10 * rows,
        "{walked} rows walked, of {rows}"
    );
}

/// Every session holds the built-in axioms, so every module's report is asked what it rests on. That costs the module's own rows, and not the table's.
#[test]
fn a_modules_report_is_settled_by_its_own_rows() {
    const N: usize = 60;
    let names: Vec<String> = (0..N).map(|k| format!("M{k}")).collect();
    let texts = (names.iter()).map(|m| (m.clone(), "pub t : Type 1\nt = Type 0\n".to_string()));
    let mut resolve = MemoryModules(texts.collect());
    let c = antt_terms::with_large_stack(move |stack| {
        check_modules(&names, &mut resolve, CheckOptions::on(stack)).expect("the session opens")
    });
    assert!(c.accepted());
    let (walked, rows) = (c.table.rows_walked_by_place.get(), c.table.len() as u64);
    assert!(walked < 10 * rows, "{walked} rows walked, of {rows}");
}

// ------------------------------------------------------------------------------------------------ which axioms a check accepts

/// Every way of checking over a project accepts what its file names and what the host names; a host that says "only these" takes nothing from the file. A
/// module that is refused so keeps its rows, does not count as waiting on another, and outranks a limit that another module met.
#[test]
fn a_host_accepts_with_the_project_file_or_without_it() {
    let room = Room::new("accepts");
    let project = r#"{"name":"l","axioms":["l.Low.a"]}"#;
    for (file, text) in [
        ("antt-project.json", project),
        ("src/Lib.antt", "pub mod Low\npub mod Top\n"),
        (
            "src/Low.antt",
            "axiom pub a : Type 1\n\naxiom pub b : Type 1\n",
        ),
        ("src/Top.antt", "pub t : Type 1\nt = l.Low.a\n"),
    ] {
        let path = room.0.join(file);
        std::fs::create_dir_all(path.parent().expect("a folder")).expect("folders");
        std::fs::write(path, text).expect("written");
    }
    let dir = room.0.clone();
    antt_terms::with_large_stack(move |stack| {
        let project = crate::project::Project::read(&dir.join("antt-project.json")).expect("read");
        let names = |names: &[&str]| names.iter().map(|n| n.to_string()).collect();
        let lacking = |list: &[crate::session::RestedOn]| -> Vec<String> {
            list.iter().map(|a| a.name.clone()).collect()
        };
        for (axioms, low, top) in [
            (AcceptedAxioms::default(), &["b"][..], &[][..]),
            (
                AcceptedAxioms::TheProjectsAnd(names(&["l.Low.b"])),
                &[],
                &[],
            ),
            (AcceptedAxioms::Only(names(&["l.Low.b"])), &["a"], &["a"]),
            (AcceptedAxioms::Only(Vec::new()), &["a", "b"], &["a"]),
        ] {
            let opts = CheckOptions {
                axioms,
                ..CheckOptions::on(stack)
            };
            let verdict = |lacks: &[&str]| match lacks {
                [] => Verdict::AcceptedWithAxioms,
                _ => Verdict::RejectedUser,
            };
            let c = crate::session::check_library(&project, 0, opts.clone()).expect("opens");
            for (name, lacks) in [("l.Low", low), ("l.Top", top)] {
                let m = c.module(name).expect("reported");
                assert_eq!(lacking(&m.not_accepted), lacks, "{name}");
                assert_eq!(m.verdict(), verdict(lacks), "{name}");
                assert!(!m.only_waiting(), "{name}");
            }
            assert!(c.module("l.Top").expect("reported").all_admitted());
            assert_eq!(Verdict::of_file(&[], None, &c.modules), verdict(low));
            let path = dir.join("src/Top.antt");
            let src = std::fs::read_to_string(&path).expect("read");
            let file = crate::session::check_path(&path, &src, opts);
            assert_eq!(lacking(&file.not_accepted), top);
            assert_eq!(file.verdict(), verdict(top));
        }
    });
    let texts = [
        ("Given", "axiom pub a : Type 1\n"),
        ("Long", "pub f : Type 1 → Type 1\nf x = x\n"),
    ];
    let starved = |accepted: &[&str]| {
        let axioms = AcceptedAxioms::Only(accepted.iter().map(|a| a.to_string()).collect());
        let mut c = run_over(&texts, &["Given", "Long"], |opts| CheckOptions {
            axioms,
            ..opts
        });
        let long = (c.modules.iter_mut().find(|m| m.name == "Long")).expect("reported");
        let at_a_limit = crate::elab::error::ElabError::new(
            crate::elab::error::ElabErrorKind::ResourceLimit,
            Default::default(),
            "a limit",
        );
        long.stopped = Some(at_a_limit.limited_by(Some(crate::elab::error::Limit::Steps)));
        Verdict::of_file(&[], None, &c.modules)
    };
    assert_eq!(starved(&["Given.a"]), Verdict::StepLimit);
    assert_eq!(starved(&[]), Verdict::RejectedUser);
}

/// An editor shows an error at the first declaration that rests on an axiom which is not accepted, and none once its host accepts the axiom.
#[test]
fn an_editor_shows_an_axiom_that_is_not_accepted() {
    use antt_ide::FrontEnd as _;
    let text = "u : Type 1\nu = Low.a\n";
    for (accepted, shown) in [(&[][..], &["u"][..]), (&["Low.a".to_string()], &[])] {
        let surface = crate::ide::Surface::on_stack(antt_terms::StackBudget::UNLIMITED)
            .with_resolver(Box::new(|_, _| {
                let low = ("Low".to_string(), "axiom pub a : Type 1\n".to_string());
                let texts = MemoryModules(Map::from_iter([low]));
                Ok(("File".to_string(), Box::new(texts)))
            }))
            .with_axioms(AcceptedAxioms::Only(accepted.to_vec()));
        let analysis = surface.analyze("File.antt", text);
        let refused: Vec<&str> = (analysis.diagnostics().into_iter())
            .filter(|d| d.kind == crate::report::AXIOM_NOT_ACCEPTED)
            .map(|d| &text[d.span.start as usize..d.span.end as usize])
            .collect();
        assert_eq!(refused, shown);
    }
}

/// One list of axioms has other names in the module that declares them, and a list with a hole in it is told each time.
#[test]
fn a_list_is_named_for_each_module() {
    let low = "pub data Two : Type 0 where\n  tt : Two\n\naxiom pub a : Two\n\npub p : Two\np = a\n\npub hole : Two\nhole = ?\n\npub q : Two\nq = hole\n\npub r : Two\nr = hole\n";
    let top = "from Low use Two, a, p\n\npub b : Two\nb = a\n\npub c : Two\nc = p\n";
    let opts = |opts| CheckOptions {
        allow_holes: true,
        ..opts
    };
    let c = run_over(&[("Low", low), ("Top", top)], &["Low", "Top"], opts);
    let on = |m: &str, d: &str| {
        let all = &c.module(m).expect("reported").decls;
        let d = all.iter().find(|it| it.name == d).expect("declared");
        [&d.depends_on_axioms, &d.depends_on_holes].map(|it| it.join(" "))
    };
    assert_eq!([on("Low", "p"), on("Top", "b")], [["a", ""], ["Low.a", ""]]);
    assert_eq!([on("Low", "q"), on("Low", "r")], [["", "hole"]; 2]);
}

/// Pinning a custom axiom by its elaborated kernel proposition digest accepts the reviewed
/// proposition, rejects any other proposition under the same name (including operator/context
/// substitution), rejects malformed specs, and invalidates authorization when trust context changes.
#[test]
fn pinned_axiom_digest_accepts_exact_proposition_and_rejects_substitution() {
    use crate::session::{axiom_digest, parse_axiom_spec};

    assert_eq!(parse_axiom_spec("Low.a"), Ok(("Low.a", None)));
    assert_eq!(parse_axiom_spec("Low.◌>>=◌"), Ok(("Low.◌>>=◌", None)));
    assert!(parse_axiom_spec("").is_err());
    assert!(parse_axiom_spec("=sha256:deadbeef").is_err());
    assert!(parse_axiom_spec("Low.a=sha256:not-hex").is_err());
    assert!(parse_axiom_spec("Low.a=sha256:1234").is_err());
    assert!(parse_axiom_spec("Low.◌>>=◌=sha256:1234").is_err());

    let benign = "axiom pub a : Type 0\n";
    let benign_top = "pub t : Type 0\nt = Low.a\n";
    let base = run_over(
        &[("Low", benign), ("Top", benign_top)],
        &["Low", "Top"],
        |o| o,
    );
    let digest = axiom_digest(
        &base.globals,
        "Low.a",
        &[],
        &[],
        antt_terms::StackBudget::UNLIMITED,
    )
    .expect("benign axiom has a digest");
    assert_eq!(digest.len(), 64);

    // Exact digest (bare or sha256:-prefixed) authorizes the benign proposition.
    for spec in [format!("Low.a={digest}"), format!("Low.a=sha256:{digest}")] {
        let ok = run_over(
            &[("Low", benign), ("Top", benign_top)],
            &["Low", "Top"],
            move |opts| CheckOptions {
                axioms: AcceptedAxioms::Only(vec![spec]),
                ..opts
            },
        );
        assert_eq!(
            ok.module("Top").expect("reported").verdict(),
            Verdict::AcceptedWithAxioms
        );
        assert!(ok.module("Top").expect("reported").not_accepted.is_empty());
    }

    // Same axiom name, different elaborated kernel proposition (⊥) is rejected under the pinned digest.
    let forged = "axiom pub a : ⊥\n";
    let forged_top = "pub boom : ⊥\nboom = Low.a\n";
    let pinned_for_forged = format!("Low.a={digest}");
    let rejected = run_over(
        &[("Low", forged), ("Top", forged_top)],
        &["Low", "Top"],
        move |opts| CheckOptions {
            axioms: AcceptedAxioms::Only(vec![pinned_for_forged]),
            ..opts
        },
    );
    let top = rejected.module("Top").expect("reported");
    assert_eq!(top.verdict(), Verdict::RejectedUser);
    assert_eq!(
        top.not_accepted
            .iter()
            .map(|a| a.whole_name())
            .collect::<Vec<_>>(),
        vec!["Low.a"]
    );

    // Operator names containing `=` can be pinned unambiguously with `=sha256:<hex>` or `=<64-hex>`.
    assert_eq!(
        parse_axiom_spec(&format!("Low.◌>>=◌=sha256:{digest}")),
        Ok(("Low.◌>>=◌", Some(digest.as_str())))
    );
    assert_eq!(
        parse_axiom_spec(&format!("Low.◌>>=◌={digest}")),
        Ok(("Low.◌>>=◌", Some(digest.as_str())))
    );

    // Malformed digest spec fails closed even when the name matches.
    let bad_spec = run_over(
        &[("Low", benign), ("Top", benign_top)],
        &["Low", "Top"],
        |opts| CheckOptions {
            axioms: AcceptedAxioms::Only(vec!["Low.a=sha256:bad".to_string()]),
            ..opts
        },
    );
    assert_eq!(
        bad_spec.module("Top").expect("reported").verdict(),
        Verdict::RejectedUser
    );

    // Changing enabled native extensions or active plugins invalidates the pinned digest.
    let digest_with_native = axiom_digest(
        &base.globals,
        "Low.a",
        &["nat"],
        &[],
        antt_terms::StackBudget::UNLIMITED,
    )
    .expect("digest with native extension");
    assert_ne!(digest_with_native, digest);
    let digest_with_plugin = axiom_digest(
        &base.globals,
        "Low.a",
        &[],
        &["HostPlugin"],
        antt_terms::StackBudget::UNLIMITED,
    )
    .expect("digest with plugin");
    assert_ne!(digest_with_plugin, digest);
    let pinned_native = format!("Low.a={digest_with_native}");
    let native_mismatch = run_over(
        &[("Low", benign), ("Top", benign_top)],
        &["Low", "Top"],
        move |opts| CheckOptions {
            axioms: AcceptedAxioms::Only(vec![pinned_native]),
            ..opts
        },
    );
    assert_eq!(
        native_mismatch.module("Top").expect("reported").verdict(),
        Verdict::RejectedUser
    );

    // Changing a referenced definition (unfold target) while keeping the axiom's surface text
    // identical MUST change the pinned digest and reject the substituted proposition.
    let target_ok = "pub Target : Type 0\nTarget = Unit {0}\n\naxiom pub a : Target\n";
    let target_bot = "pub Target : Type 0\nTarget = ⊥\n\naxiom pub a : Target\n";
    let use_target = "pub u : Low.Target\nu = Low.a\n";
    let base_ref = run_over(
        &[("Low", target_ok), ("Top", use_target)],
        &["Low", "Top"],
        |o| o,
    );
    let ref_digest = axiom_digest(
        &base_ref.globals,
        "Low.a",
        &[],
        &[],
        antt_terms::StackBudget::UNLIMITED,
    )
    .expect("digest with referenced definition");
    let pinned_ok = format!("Low.a={ref_digest}");
    let accepted_ref = run_over(
        &[("Low", target_ok), ("Top", use_target)],
        &["Low", "Top"],
        move |opts| CheckOptions {
            axioms: AcceptedAxioms::Only(vec![pinned_ok]),
            ..opts
        },
    );
    assert_eq!(
        accepted_ref.module("Top").expect("reported").verdict(),
        Verdict::AcceptedWithAxioms
    );
    let substituted = |entry| {
        run_over(
            &[("Low", target_bot), ("Top", use_target)],
            &["Low", "Top"],
            move |opts| CheckOptions {
                axioms: AcceptedAxioms::Only(vec![entry]),
                ..opts
            },
        )
    };
    let bare = substituted("Low.a".to_owned());
    assert_eq!(
        bare.module("Top").expect("reported").verdict(),
        Verdict::AcceptedWithAxioms
    );
    let rejected_ref = substituted(format!("Low.a={ref_digest}"));
    let top = rejected_ref.module("Top").expect("reported");
    assert_eq!(top.verdict(), Verdict::RejectedUser);
    assert_eq!(
        top.not_accepted
            .iter()
            .map(|a| a.whole_name())
            .collect::<Vec<_>>(),
        ["Low.a"]
    );
}

/// Publicly re-exporting a dependency module through a facade (one or more hops, fresh or cached)
/// propagates its axioms into the facade's `rests_on` and rejects them unless explicitly accepted (C104).
/// A `pub use` inside a private named block does not publicly forward the dependency.
#[test]
fn reexported_module_axiom_is_not_accepted_through_facade() {
    let dep = "axiom pub a : Type 0\n";
    let facade = "pub use Dep\n";
    let facade2 = "pub use Facade\n";
    let private_block = "use Dep\n\nmod Hidden where\n  pub mod Inner where\n    pub x : Type 0 → Type 0\n    x y = y\n\npub ok : Type 0 → Type 0\nok x = x\n";
    let texts = [
        ("Dep", dep),
        ("Facade", facade),
        ("Facade2", facade2),
        ("PrivateBlock", private_block),
    ];

    let room = Room::new("facade_axioms");
    let cache_dir = room.0.join("cache");
    std::fs::create_dir_all(&cache_dir).expect("cache dir");

    for run in 0..2 {
        let cache1 = cache_dir.clone();
        let unapproved = run_over(&texts, &["Facade2"], move |opts| CheckOptions {
            axioms: AcceptedAxioms::Only(Vec::new()),
            cache: Some(Cache {
                dir: cache1,
                threads: 0,
            }),
            ..opts
        });
        let f2 = unapproved.module("Facade2").expect("reported");
        assert_eq!(
            f2.verdict(),
            Verdict::RejectedUser,
            "run {run}: unaccepted re-exported axiom must fail"
        );
        assert_eq!(
            f2.not_accepted
                .iter()
                .map(|a| a.whole_name())
                .collect::<Vec<_>>(),
            vec!["Dep.a"],
            "run {run}"
        );
        assert_eq!(
            unapproved
                .axioms_rested_on()
                .iter()
                .map(|a| a.whole_name())
                .collect::<Vec<_>>(),
            vec!["Dep.a"],
            "run {run}"
        );

        let cache2 = cache_dir.clone();
        let approved = run_over(&texts, &["Facade2"], move |opts| CheckOptions {
            axioms: AcceptedAxioms::Only(vec!["Dep.a".to_string()]),
            cache: Some(Cache {
                dir: cache2,
                threads: 0,
            }),
            ..opts
        });
        let f2 = approved.module("Facade2").expect("reported");
        assert_eq!(f2.verdict(), Verdict::AcceptedWithAxioms, "run {run}");
        assert!(f2.not_accepted.is_empty(), "run {run}");

        // Private named block forwarding `Dep` must not taint the enclosing module.
        let cache3 = cache_dir.clone();
        let private_ok = run_over(&texts, &["PrivateBlock"], move |opts| CheckOptions {
            axioms: AcceptedAxioms::Only(Vec::new()),
            cache: Some(Cache {
                dir: cache3,
                threads: 0,
            }),
            ..opts
        });
        let pb = private_ok.module("PrivateBlock").expect("reported");
        assert_eq!(pb.verdict(), Verdict::Accepted, "run {run}");
        assert!(pb.not_accepted.is_empty(), "run {run}");
    }

    // A selected block exports neither its parent's axiom nor a sibling's.
    let blocks =
        "axiom pub a : Type 0\n\npub mod Inner where\n  pub x : Type 0 → Type 0\n  x y = y\n";
    for _ in 0..2 {
        let cached = over(room.0.join("blocks"), false);
        let checked = run_over(
            &[("Dep", blocks), ("Facade", "pub use Dep.Inner\n")],
            &["Facade"],
            move |opts| {
                cached(CheckOptions {
                    axioms: AcceptedAxioms::Only(Vec::new()),
                    ..opts
                })
            },
        );
        assert_eq!(
            checked.module("Facade").unwrap().verdict(),
            Verdict::Accepted
        );
    }
}

#[test]
fn pinned_axiom_loads_opaque_dependencies_on_warm_runs() {
    let low = "pub T : Type 1\nT = Type 0\n\naxiom pub a : T\n";
    let base = run_over(&[("Low", low)], &["Low"], |o| o);
    let digest = crate::session::axiom_digest(
        &base.globals,
        "Low.a",
        &[],
        &[],
        antt_terms::StackBudget::UNLIMITED,
    )
    .expect("digest of Low.a");
    let room = Room::new("warm-pin");
    for name in ["x", "x", "y"] {
        let top = format!("pub {name} : Low.T\n{name} = Low.a\n");
        let cached = over(room.0.join("c"), false);
        let pin = format!("Low.a={digest}");
        let checked = run_over(
            &[("Low", low), ("Top", &top)],
            &["Low", "Top"],
            move |opts| {
                cached(CheckOptions {
                    axioms: AcceptedAxioms::Only(vec![pin]),
                    ..opts
                })
            },
        );
        for module in ["Low", "Top"] {
            assert_eq!(
                checked.module(module).unwrap().verdict(),
                Verdict::AcceptedWithAxioms
            );
        }
    }
}

#[test]
fn direct_hosts_and_progress_agree_on_public_children() {
    use crate::session::{Event, Progress, ProjectModules, check_project, try_check_with};
    use std::sync::{Arc, Mutex};
    antt_terms::with_large_stack(|stack| {
        let room = Room::new("host-child");
        let write = |path: &str, text: &str| {
            let file = room.0.join(path);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, text).unwrap();
        };
        let src = "pub use dep\n";
        write(
            "app/antt-project.json",
            r#"{"name":"app","mounts":{"dep":"../dep"}}"#,
        );
        write("app/src/Lib.antt", "pub mod Fac\n");

        write("dep/antt-project.json", r#"{"name":"dep"}"#);
        write("dep/src/Ax.antt", "axiom pub b : Type 0\n");
        let file = room.0.join("app/src/Fac.antt");
        for (root, allow, expected) in [
            ("pub mod Ax\n", false, Verdict::RejectedUser),
            ("pub mod Ax\n", true, Verdict::AcceptedWithAxioms),
            ("mod Ax\n", false, Verdict::Accepted),
        ] {
            write("dep/src/Lib.antt", root);
            let project =
                crate::project::Project::read(&room.0.join("app/antt-project.json")).unwrap();
            let app = project
                .libraries
                .iter()
                .position(|lib| lib.name == "app")
                .unwrap();
            let resolver = || ProjectModules::new(project.clone(), app);
            let opts = CheckOptions {
                axioms: AcceptedAxioms::Only(if allow {
                    vec!["dep.Ax.b".into()]
                } else {
                    vec![]
                }),
                ..CheckOptions::on(stack)
            };
            // The same declared module before its first save, supplied by a
            // host without a path, and finally present on disk.
            assert!(!file.exists());
            let unsaved = check_with(src, "app.Fac", &mut resolver(), opts.clone());
            let path = crate::session::try_check_path(&file, src, opts.clone()).unwrap();
            let mut held = crate::session::HeldTexts::new(Box::new(resolver()));
            held.hold("app.Fac", "", None);
            let pathless = check_with(src, "app.Fac", &mut held, opts.clone());
            assert!(!file.exists());
            std::fs::write(&file, [0xff]).unwrap();
            let undecodable = check_with(src, "app.Fac", &mut resolver(), opts.clone());
            let from_path = crate::session::try_check_path(&file, src, opts.clone()).unwrap();
            for checked in [&unsaved, &path, &pathless, &undecodable, &from_path] {
                assert_eq!(checked.verdict(), expected);
                let missing: Vec<_> = checked
                    .not_accepted
                    .iter()
                    .map(|a| a.whole_name())
                    .collect();
                if expected == Verdict::RejectedUser {
                    assert_eq!(missing, ["dep.Ax.b"]);
                } else {
                    assert!(missing.is_empty());
                }
            }
            assert_eq!(std::fs::read(&file).unwrap(), [0xff]);
            if allow {
                // Only the entry has a replacement buffer. A broken dependency
                // must still fail even when its axiom is explicitly accepted.
                std::fs::write(room.0.join("dep/src/Lib.antt"), [0xff]).unwrap();
                let broken = crate::session::try_check_path(&file, src, opts.clone());
                assert!(!broken.is_ok_and(|checked| checked.accepted()));
                write("dep/src/Lib.antt", root);
            }
            write("app/src/Fac.antt", src);
            // The same module in both permitted locations has no unique
            // source, even if the caller supplies the identical text.
            let duplicate = room.0.join("app/src/Fac/Lib.antt");
            write("app/src/Fac/Lib.antt", src);
            let ambiguous = check_with(src, "app.Fac", &mut resolver(), opts.clone());
            assert_eq!(ambiguous.verdict(), Verdict::NoModule);
            assert!(
                ambiguous
                    .stopped
                    .as_ref()
                    .unwrap()
                    .message
                    .to_string()
                    .contains("two files")
            );
            let at_path = crate::session::try_check_path(&file, src, opts.clone()).unwrap();
            assert_eq!(at_path.verdict(), Verdict::NoModule);
            let cached = over(room.0.join("cache"), false)(opts.clone());
            let editor =
                try_check_with((&file, src), "app.Fac", &mut resolver(), (cached, false)).unwrap();
            assert_eq!(editor.verdict(), Verdict::NoModule);
            std::fs::remove_file(duplicate).unwrap();
            if expected == Verdict::RejectedUser {
                for record_info in [false, true] {
                    let result = check_with(
                        src,
                        "app.Scratch",
                        &mut resolver(),
                        CheckOptions {
                            record_info,
                            ..opts.clone()
                        },
                    );
                    assert_eq!(result.verdict(), Verdict::RejectedUser);
                    assert!(
                        result
                            .not_accepted
                            .iter()
                            .any(|a| a.whole_name() == "dep.Ax.b")
                    );
                    let declared = check_with(
                        src,
                        "app.Fac",
                        &mut resolver(),
                        CheckOptions {
                            record_info,
                            ..opts.clone()
                        },
                    );
                    assert_eq!(declared.verdict(), expected);
                }
                write("dep/src/Lib.antt", "pub mod Ax\npub mod Loop\n");
                write("dep/src/Loop.antt", "use dep.Loop\n");
                let cyclic =
                    crate::project::Project::read(&room.0.join("app/antt-project.json")).unwrap();
                for record_info in [false, true] {
                    let result = check_with(
                        src,
                        "app.Scratch",
                        &mut ProjectModules::new(cyclic.clone(), app),
                        CheckOptions {
                            record_info,
                            ..opts.clone()
                        },
                    );
                    assert_eq!(result.verdict(), Verdict::RejectedUser);
                    assert!(
                        result
                            .not_accepted
                            .iter()
                            .any(|a| a.whole_name() == "dep.Ax.b")
                    );
                }
                write("dep/src/Lib.antt", root);
                std::fs::remove_file(room.0.join("dep/src/Loop.antt")).unwrap();
                for name in ["Scratch", "app.Lib", "app.app", "Fac"] {
                    for (text, verdict) in [
                        (src, Verdict::NoModule),
                        ("use dep\n", Verdict::Accepted),
                        ("pub use dep.Ax.{b}\n", Verdict::RejectedUser),
                    ] {
                        let host = check_with(text, name, &mut resolver(), opts.clone());
                        assert_eq!(host.verdict(), verdict, "{name}: {text}");
                        let cached = over(room.0.join("cache"), false)(opts.clone());
                        let editor =
                            try_check_with((&file, text), name, &mut resolver(), (cached, false))
                                .unwrap();
                        assert_eq!(editor.verdict(), verdict, "cached {name}: {text}");
                    }
                }
            }
            let direct = check_with(src, "app.Fac", &mut resolver(), opts.clone());
            assert_eq!(direct.verdict(), expected);
            let editor = try_check_with(
                (&file, src),
                "app.Fac",
                &mut resolver(),
                (opts.clone(), false),
            )
            .unwrap();
            assert_eq!(editor.verdict(), expected);

            let events = Arc::new(Mutex::new(Vec::new()));
            let sink = events.clone();
            let progress = Progress::to(move |event| {
                if let Event::Done {
                    module, verdict, ..
                } = event
                {
                    sink.lock().unwrap().push((module.to_string(), verdict));
                }
            });
            let checked = check_project(
                &project,
                &[app],
                CheckOptions {
                    progress: Some(progress),
                    ..opts
                },
            )
            .unwrap();
            assert_eq!(
                checked.session.module("app.Fac").unwrap().verdict(),
                expected
            );
            let reports: Vec<_> = checked
                .session
                .modules
                .iter()
                .map(|m| (m.name.clone(), m.verdict()))
                .collect();
            assert_eq!(*events.lock().unwrap(), reports);
            std::fs::remove_file(&file).unwrap();
        }
    });
}

#[test]
fn pins_include_registered_plugins_even_when_unused() {
    antt_terms::with_large_stack(|stack| {
        let src = "axiom pub a : Type 1\n";
        let resolver = || {
            let plugins = crate::plugin::Plugins::new(vec![std::sync::Arc::new(Assumes)]).unwrap();
            let inner = MemoryModules(Map::from_iter([("User".to_string(), src.to_string())]));
            crate::plugin::WithPlugins::new(Box::new(inner), plugins).unwrap()
        };
        let base = check_with(src, "User", &mut resolver(), CheckOptions::on(stack));
        for (roots, expected) in [
            (&[][..], Verdict::RejectedUser),
            (&["G"][..], Verdict::AcceptedWithAxioms),
        ] {
            let digest =
                crate::session::axiom_digest(&base.globals, "User.a", &[], roots, stack).unwrap();
            let opts = CheckOptions {
                axioms: AcceptedAxioms::Only(vec![format!("User.a={digest}")]),
                ..CheckOptions::on(stack)
            };
            let direct = check_with(src, "User", &mut resolver(), opts.clone());
            assert_eq!(direct.verdict(), expected);
            let graph = check_modules(&["User".into()], &mut resolver(), opts).unwrap();
            assert_eq!(graph.module("User").unwrap().verdict(), expected);
        }
    });
}

#[test]
fn live_edits_refresh_public_child_diagnostics() {
    use antt_ide::FrontEnd as _;
    let room = Room::new("live-facade");
    for (name, text) in [
        (
            "app/antt-project.json",
            r#"{"name":"app","mounts":{"dep":"../dep"}}"#,
        ),
        ("app/src/Lib.antt", "pub mod Fac\n"),
        ("app/src/Fac.antt", "use dep\n"),
        ("dep/antt-project.json", r#"{"name":"dep"}"#),
        ("dep/src/Lib.antt", "pub mod Ax\n"),
        ("dep/src/Ax.antt", "axiom pub b : Type 0\n"),
    ] {
        let file = room.0.join(name);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, text).unwrap();
    }
    antt_terms::with_large_stack(move |stack| {
        let file = room.0.join("app/src/Fac.antt").display().to_string();
        let surface = || {
            crate::ide::Surface::on_stack(stack).with_cache(Some(Cache {
                dir: room.0.join("cache"),
                threads: 1,
            }))
        };
        let live = surface().holding(std::rc::Rc::new(crate::session::Held::new(true)));
        for text in [
            "use dep\n",
            "pub use dep\n",
            "use dep\n",
            "pub use dep as D\n",
            "use dep as D\n",
        ] {
            let diagnostics = |s: &crate::ide::Surface| {
                let analysis = s.analyze(&file, text);
                analysis
                    .diagnostics()
                    .into_iter()
                    .filter(|d| d.kind == crate::report::AXIOM_NOT_ACCEPTED)
                    .map(|d| d.message.to_string())
                    .collect::<Vec<_>>()
            };
            let actual = diagnostics(&live);
            assert_eq!(actual, diagnostics(&surface()), "{text}");
            assert_eq!(
                actual.iter().any(|m| m.contains("dep.Ax.b")),
                text.starts_with("pub "),
                "{text}"
            );
        }
    });
}

#[test]
fn memory_facades_follow_public_children() {
    antt_terms::with_large_stack(|stack| {
        let opts = CheckOptions {
            axioms: AcceptedAxioms::Only(vec![]),
            ..CheckOptions::on(stack)
        };
        for (src, dep, expected) in [
            ("pub use Dep\n", "pub mod Ax\n", Verdict::RejectedUser),
            ("use Dep\n", "pub mod Ax\n", Verdict::Accepted),
            ("pub use Dep\n", "mod Ax\n", Verdict::Accepted),
        ] {
            let mut resolver = MemoryModules(Map::from_iter([
                ("Dep".into(), dep.into()),
                ("Dep.Ax".into(), "axiom pub b : Type 0\n".into()),
            ]));
            for stored in [false, true] {
                if stored {
                    resolver.0.insert("Fac".into(), src.into());
                }
                let direct = check_with(src, "Fac", &mut resolver, opts.clone());
                assert_eq!(direct.verdict(), expected, "{src} {dep}");
                assert_eq!(
                    direct
                        .not_accepted
                        .iter()
                        .any(|a| a.whole_name() == "Dep.Ax.b"),
                    expected == Verdict::RejectedUser
                );
            }
            let room = Room::new("memory-children");
            let cached = over(room.0.join("cache"), false)(opts.clone());
            for options in [opts.clone(), cached.clone(), cached] {
                let checked = check_modules(&["Fac".into()], &mut resolver, options).unwrap();
                let root = checked.module("Fac").unwrap();
                assert_eq!(root.verdict(), expected);
            }
        }
    });
}

#[test]
fn unsaved_facade_keeps_host_children() {
    antt_terms::with_large_stack(|stack| {
        for line in ["pub use D\nfrom F.S use T\n", "pub use F.S\n"] {
            for header in ["", "pub mod S\n"] {
                for stored in [false, true] {
                    let src = format!("{header}{line}");
                    let mut resolver = MemoryModules(Map::from_iter([
                        ("D".into(), String::new()),
                        ("F.S".into(), "pub T : Type 1\nT = Type 0\n".into()),
                    ]));
                    if stored {
                        resolver.0.insert("F".into(), src.clone());
                    }
                    let result = check_with(&src, "F", &mut resolver, CheckOptions::on(stack));
                    assert_eq!(
                        result.verdict().builds(),
                        !stored || !header.is_empty(),
                        "{src} {stored}: {:?}",
                        result.stopped
                    );
                }
            }
        }
    });
}

#[test]
fn dotted_host_entry_needs_no_parent_line_but_its_imports_do() {
    antt_terms::with_large_stack(|stack| {
        let room = Room::new("dotted-entry");
        let opts = CheckOptions::on(stack);
        let cached = over(room.0.join("cache"), false)(opts.clone());
        for parent in [None, Some("pub mod M\n"), Some("pub mod M\npub mod App\n")] {
            let mut resolver = MemoryModules(Map::from_iter([
                ("c.M".into(), "pub T : Type 1\nT = Type 0\n".into()),
                ("c.M.Ax".into(), "axiom pub b : Type 0\n".into()),
            ]));
            if let Some(src) = parent {
                resolver.0.insert("c".into(), src.into());
            }
            let check = |resolver: &mut MemoryModules, opts| {
                check_with("pub use c.M\n", "c.App", resolver, opts)
            };
            for options in [opts.clone(), cached.clone()] {
                let plain = check(&mut resolver, options);
                assert_eq!(
                    plain.verdict(),
                    Verdict::Accepted,
                    "{parent:?}: {:?}",
                    plain.stopped
                );
            }
            resolver.0.insert("c.M".into(), "pub mod Ax\n".into());
            for options in [opts.clone(), cached.clone(), cached.clone()] {
                let result = check(&mut resolver, options);
                assert_eq!(result.verdict(), Verdict::RejectedUser);
                assert!(
                    result
                        .not_accepted
                        .iter()
                        .any(|a| a.whole_name() == "c.M.Ax.b")
                );
            }
            resolver.0.insert("c".into(), "pub mod App\n".into());
            let missing = check(&mut resolver, opts.clone());
            assert!(missing.stopped.is_some());
        }
    });
}
