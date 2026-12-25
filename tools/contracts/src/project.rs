//! Deterministic starter files, sidecars and explicit input locks.
use crate::{Inspect, Problem, Result, Target, digest, incomplete, input, invalid, wire};
use clap::{Args, ValueEnum};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
};

mod review;
pub use review::{interface, require_helpers};
pub const INTERFACE: &str = "verification/interface.json";
pub const MANIFEST: &str = "rattle-contract.json";
pub const LOCK: &str = "rattle-contract.lock.json";
pub const SCOPE: &str = "verification/scope.json";
pub const REGISTRY: &str = "verification/obligations.json";
pub const PROJECTION: &str = "verification/projection.json";
pub const CASE: &str = "verification/cases/interleaved.json";
pub const CONTROLS: &str = "verification/negative/controls.json";
pub const MODEL: &str = "verification/model/src/main.rt";
pub const CASE_BYTES: &[u8] = include_bytes!("../templates/common/interleaved.json");
pub const DOMAIN: &[u8] = include_bytes!("../templates/common/domain.rs");
pub const PROPERTIES: [&str; 6] = [
    "init",
    "conservation",
    "ownership",
    "authorization",
    "progress",
    "settlement",
];
pub type Files = BTreeMap<String, Vec<u8>>;
pub fn json_bytes(value: &Value) -> Vec<u8> {
    let mut b = serde_json::to_vec_pretty(value).unwrap();
    b.push(b'\n');
    b
}
pub fn io(e: std::io::Error) -> Problem {
    incomplete(e.to_string())
}
#[derive(Args)]
pub struct Init {
    #[arg(long)]
    pub target: Target,
    #[arg(long,default_value="reservation",value_parser=["reservation"])]
    template: String,
    /// Include the checked two-ticket example and its proof sources
    #[arg(long)]
    reference: bool,
    /// Accept the fixed local reference assumptions and host schedule
    #[arg(long, requires = "reference")]
    approve_scope: bool,
    #[arg(long)]
    out: PathBuf,
}
#[derive(Args)]
pub struct Attach {
    #[command(flatten)]
    input: Inspect,
    #[arg(long)]
    out: PathBuf,
}
#[derive(Args)]
pub struct Project {
    #[arg(long, default_value = ".")]
    pub project: PathBuf,
}
#[derive(Args)]
pub struct Generate {
    #[command(flatten)]
    root: Project,
    #[arg(long)]
    check: bool,
}
#[derive(Args)]
pub struct Lock {
    #[command(flatten)]
    root: Project,
    #[arg(long)]
    update: bool,
}
pub fn id(target: Target) -> String {
    target.to_possible_value().unwrap().get_name().to_owned()
}
pub fn target(v: &Value) -> Result<Target> {
    if v["schema"] != "wc/project/1" {
        return Err(invalid("Expected wc/project/1"));
    }
    Target::from_str(v["target"].as_str().unwrap_or(""), false).map_err(invalid)
}
pub fn load(root: &Path) -> Result<Value> {
    let v = wire::read(&root.join(MANIFEST))?;
    target(&v)?;
    if v["scope"] != SCOPE
        || v["obligations"] != REGISTRY
        || v["projection"] != PROJECTION
        || v["claim"] != "local"
    {
        return Err(invalid("Unsupported project layout or claim"));
    }
    Ok(v)
}
pub fn put(root: &Path, name: &str, data: &[u8]) -> Result<()> {
    let path = root.join(name);
    fs::create_dir_all(path.parent().unwrap()).map_err(io)?;
    fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(path)
        .map_err(io)?
        .write_all(data)
        .map_err(io)
}
fn scan(
    root: &Path,
    path: &Path,
    src: bool,
    out: &mut BTreeMap<String, String>,
    budget: &mut u64,
    depth: u32,
) -> Result<()> {
    if depth > 20 {
        return Err(incomplete("Source path depth limit"));
    }
    for item in fs::read_dir(path).map_err(io)? {
        let item = item.map_err(io)?;
        let p = item.path();
        let name = p
            .strip_prefix(root)
            .unwrap()
            .to_str()
            .ok_or_else(|| invalid("Non-UTF8 path"))?;
        if item.file_type().map_err(io)?.is_symlink() {
            return Err(invalid(format!("Link in input tree: {name}")));
        }
        if name == ".git" || (!src && matches!(name, LOCK | ".rattle-contract")) {
            continue;
        }
        if item.file_type().map_err(io)?.is_dir() {
            if item.file_name() == "target" {
                continue;
            }
            scan(root, &p, src, out, budget, depth + 1)?;
        } else {
            if out.len() >= 4096 {
                return Err(incomplete("Tree file limit"));
            }
            let b = input::read(&p, (*budget).min(input::BYTE_LIMIT))?;
            *budget -= b.len() as u64;
            out.insert(name.to_owned(), digest(&b));
        }
    }
    Ok(())
}
pub fn tree(root: &Path, src: bool) -> Result<Value> {
    let mut files = BTreeMap::new();
    let mut budget = 64 * 1024 * 1024;
    scan(root, root, src, &mut files, &mut budget, 0)?;
    Ok(json!(files))
}
pub fn manifest(t: Target) -> Value {
    let (kind, package) = match t {
        Target::Near => ("near-sandbox", "wc-near-template"),
        Target::Acki => ("avm-local-stand", "rattle-acki-reservation"),
    };
    let mut actors =
        vec![json!({"id":"vault","source":"contracts/vault","package":package,"code":"local"})];
    let worker = if t == Target::Near {
        "wc-worker-template"
    } else {
        "rattle-acki-worker"
    };
    actors.push(json!({"id":"worker","source":"contracts/worker","package":worker,"code":"local"}));
    json!({"schema":"wc/project/1","target":id(t),"claim":"local","actors":actors,
        "runtime":{"kind":kind,"config":"runtime.json"},"scope":SCOPE,"obligations":REGISTRY,
        "projection":PROJECTION,"cases":["interleaved"],"bounds":{"maxSteps":64,"maxActors":4,"maxPending":8,"maxSchedules":16}})
}
fn sdk(root: &Path, t: Target) -> Result<()> {
    macro_rules! copy {
        ($src:literal,$actor:literal,$name:literal) => {
            put(
                root,
                concat!("contracts/", $actor, "/", $name),
                include_bytes!(concat!("../templates/", $src, "/", $name)),
            )?
        };
    }
    macro_rules! guest {
        ($src:literal,$actor:literal) => {{
            copy!($src, $actor, "Cargo.toml");
            copy!($src, $actor, "Cargo.lock");
            copy!($src, $actor, "src/lib.rs");
        }};
    }
    match t {
        Target::Near => {
            guest!("near", "vault");
            guest!("worker", "worker");
        }
        Target::Acki => {
            guest!("acki", "vault");
            guest!("acki-worker", "worker");
            copy!("acki-worker", "worker", "avm-contract.toml");
            copy!("acki", "vault", "avm-contract.toml");
        }
    }
    put(root, "contracts/vault/src/domain.rs", DOMAIN)
}
pub const PROJECTION_FIELDS: [&str; 6] =
    ["free", "pending", "done", "consumed", "effects", "decision"];

pub fn projection() -> Value {
    json!({"schema":"wc/projection/1","version":"reservation-v1","unit":"application-credit",
    "amount":"canonical-decimal-u128","fields":PROJECTION_FIELDS,
    "source":"poststate-and-committed-effects","required":true,"frame":"exact-keys","order":"causal"})
}
pub fn controls() -> Value {
    json!([
        "first-write",
        "missing-request",
        "wrong-beneficiary",
        "second-credit",
        "wrong-peer",
        "wrong-sender",
        "stale-resolution",
        "handler-without-ticket"
    ])
}
pub fn candidate_registry() -> Value {
    let properties:Vec<Value>=PROPERTIES.iter().map(|name|json!({"propertyId":name,"actor":"vault","version":"1","origin":"WC/1 §4.2","review":"candidate","methods":["reserve","resolve"],"predicate":name,"definition":"transition","source":MODEL,"theorems":[],"assumptions":["authenticated-commands"],"cases":["interleaved"],"controls":controls(),"proof":null})).collect();
    json!({"schema":"wc/obligations/1","properties":properties})
}
pub fn scope(t: Target, approved: bool) -> Value {
    json!({"schema":"wc/scope/1","target":id(t),"actor":"vault","version":"1",
        "methods":["reserve","resolve"],"properties":PROPERTIES,"cases":["interleaved"],"peers":["P","Q"],
        "hostOrders":[[1,2,3,4,5,6]],"modelOrders":{"chains":[[1,4,5,6],[2,3]],"required":15},
        "assumptions":["authenticated-commands","initial-supply-10","two-fixed-peers","application-credits-only","local-sdk-codecs","host-meter","no-liveness"],
        "approved":approved})
}
fn create(out: &Path, m: Value, attached: bool, approved: bool) -> Result<Value> {
    let t = target(&m)?;
    if out.try_exists().map_err(io)? {
        return Err(invalid("Output must be a new directory"));
    }
    let runtime = crate::host::profile(t, &m["bounds"], approved)?;
    fs::create_dir(out).map_err(io)?;
    put(out, MANIFEST, &json_bytes(&m))?;
    put(out, ".gitignore", b"/.rattle-contract/\n**/target/\n")?;
    put(out, "runtime.json", &json_bytes(&runtime))?;
    if !attached {
        sdk(out, t)?;
    }
    put(out, INTERFACE, &json_bytes(&interface(t, attached)))?;
    put(out, SCOPE, &json_bytes(&scope(t, approved)))?;
    put(
        out,
        REGISTRY,
        &json_bytes(&if m["model"] == "reservation-v1" {
            crate::proof::registry()
        } else {
            candidate_registry()
        }),
    )?;
    put(out, PROJECTION, &json_bytes(&projection()))?;
    put(out, CASE, CASE_BYTES)?;
    put(out, CONTROLS, &json_bytes(&controls()))?;
    if m["model"] == "reservation-v1" {
        put(out, MODEL, crate::proof::BODY)?;
        put(out, crate::proof::THEOREMS, crate::proof::SPECS)?;
        put(out, crate::proof::TACTIC, crate::proof::PROOFS)?;
    } else {
        put(
            out,
            MODEL,
            b"// Define transition and prove the obligations before checking this project\n",
        )?;
        put(
            out,
            "verification/proofs/reservation.antt",
            b"-- Supply the reviewed reservation theorems\n",
        )?;
    }
    if !attached {
        generate_at(out, false)?;
    }
    Ok(
        json!({"operation":if attached{"attach"}else{"init"},"project":out,"modelProof":"unproved","target":id(t),"obligations":PROPERTIES}),
    )
}
pub fn init(args: Init) -> Result<Value> {
    let mut m = manifest(args.target);
    if args.reference {
        m["model"] = json!("reservation-v1");
    }
    create(&args.out, m, false, args.approve_scope)
}
pub fn attach(args: Attach) -> Result<Value> {
    let a = args.input;
    if a.readback.is_some() {
        return Err(invalid("Attach requires a source or Wasm"));
    }
    let mut selection = json!({});
    let wasm = input::select(&a, &mut selection)?;
    let bytes = input::read(&wasm, input::BYTE_LIMIT)?;
    crate::wasm::inventory(&bytes)?;
    let mut m = manifest(a.target);
    m["actors"] = json!([{"id":"vault","wasm":"artifacts/contract.wasm","code":"observed"}]);
    let companions = crate::binding::companions(&a, &bytes)?;
    if let Some((triple, _)) = &companions {
        m["actors"][0]["triple"] = triple.clone();
    }
    let original = if let Some(source) = &a.source {
        let root = source.canonicalize().map_err(io)?;
        let parent = args
            .out
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."))
            .canonicalize()
            .map_err(io)?;
        if parent.starts_with(&root) {
            return Err(invalid("Sidecar must be outside source"));
        }
        tree(&root, true)?
    } else {
        Value::Null
    };
    m["selection"] = selection["selection"].clone();
    m["wasmSha256"] = json!(digest(&bytes));
    let mut report = create(&args.out, m, true, false)?;
    put(&args.out, "original.json", &json_bytes(&original))?;
    put(&args.out, "artifacts/contract.wasm", &bytes)?;
    if let Some((triple, files)) = companions {
        for (name, data) in files {
            put(&args.out, &format!("artifacts/{name}"), &data)?;
        }
        report["triple"] = triple;
    }
    generate_at(&args.out, false)?;
    Ok(report)
}
fn generated(root: &Path) -> Result<Value> {
    let m = load(root)?;
    let mut result = json!({"schema":"wc/inputs/1","actors":m["actors"],"target":m["target"],"bounds":m["bounds"]});
    for name in [
        INTERFACE,
        SCOPE,
        PROJECTION,
        REGISTRY,
        CASE,
        CONTROLS,
        "runtime.json",
    ] {
        result[name] = wire::read(&input::confined(root, Path::new(name))?)?;
    }
    result["review"] = review::describe(root, &m, &result)?;
    Ok(result)
}
fn replace(root: &Path, path: &str, data: &[u8]) -> Result<()> {
    let mut f = tempfile::NamedTempFile::new_in(root).map_err(io)?;
    f.write_all(data).map_err(io)?;
    f.persist(root.join(path)).map_err(|e| io(e.error))?;
    Ok(())
}
const GENERATED: &str = "verification/generated.json";
fn generate_at(root: &Path, check: bool) -> Result<Value> {
    let next = generated(root)?;
    let data = json_bytes(&next);
    let path = root.join(GENERATED);
    let previous = if path.try_exists().map_err(io)? {
        input::read(
            &input::confined(root, Path::new(GENERATED))?,
            input::BYTE_LIMIT,
        )?
    } else {
        Vec::new()
    };
    let same = previous == data;
    let before = if previous.is_empty() {
        Value::Null
    } else {
        wire::parse(&previous)?
    };
    let mut report = json!({"operation":"generate","changed":!same,"sha256":digest(&data),
        "changes":review::changes(&before["review"],&next["review"]),"semanticsApproved":false});
    if !same {
        if check {
            report["exit"] = json!(2);
            report["error"] =
                json!({"code":"GENERATION_DRIFT","message":"Regenerate verification inputs"});
        } else {
            replace(root, GENERATED, &data)?;
        }
    }
    Ok(report)
}
pub fn generate(args: Generate) -> Result<Value> {
    generate_at(&args.root.project, args.check)
}
pub fn snapshot(root: &Path) -> Result<Value> {
    let files = tree(root, false)?;
    let inputs = generated(root)?;
    let path = input::confined(root, Path::new(GENERATED))?;
    if input::read(&path, input::BYTE_LIMIT)? != json_bytes(&inputs) {
        return Err(Problem(
            2,
            "GENERATION_DRIFT",
            "Regenerate verification inputs".into(),
        ));
    }
    Ok(
        json!({"schema":"wc/lock/1","files":files,"inputs":inputs,"helpers":review::helpers(target(&load(root)?)?),
        "driver":digest(&input::read(&std::env::current_exe().map_err(io)?,128*1024*1024)?),
        "checkerGraph":crate::proof::graph(),"oracle":crate::compare::oracle_hash()?,"oracleProtocol":"wc/step/1","sourceBinding":"missing"}),
    )
}
pub fn verify(root: &Path) -> Result<Value> {
    let before = wire::read(&root.join(LOCK))
        .map_err(|_| Problem(2, "LOCK_MISSING", "Run lock --update".into()))?;
    let after = snapshot(root)?;
    if before != after {
        return Err(Problem(2, "STALE_LOCK", "Project inputs changed".into()));
    }
    Ok(after)
}
pub fn lock(args: Lock) -> Result<Value> {
    let root = &args.root.project;
    if !args.update {
        verify(root)?;
        return Ok(json!({"operation":"lock","changed":false}));
    }
    let before = if root.join(LOCK).exists() {
        wire::read(&root.join(LOCK))?
    } else {
        Value::Null
    };
    let after = snapshot(root)?;
    if before != after {
        replace(root, LOCK, &json_bytes(&after))?;
    }
    Ok(
        json!({"operation":"lock","changed":before!=after,"priorEvidenceValid":before==after,"before":before,"after":after,"changes":review::locked(&before,&after),"semanticsApproved":false}),
    )
}
pub fn doctor(args: Project) -> Result<Value> {
    let m = load(&args.project)?;
    Ok(
        json!({"operation":"doctor","target":m["target"],"host":m["runtime"],"oracle":crate::compare::oracle_hash().ok(),"lock":verify(&args.project).is_ok(),"runtimeAdmission":"not-run","modelProof":"not-run"}),
    )
}
