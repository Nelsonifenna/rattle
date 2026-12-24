//! Read declaration records from the local checker only. The pinned AnTT
//! format is Stated + APT3 (antt-formats, head.rs and parts.rs).
use crate::{Problem, Result, digest};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

const MODULE: &str = "Rattle-program-specs";
fn bad() -> Problem {
    Problem(
        3,
        "UNCHECKED_DEPENDENCY",
        "Invalid checked AnTT module".into(),
    )
}
struct Reader<'a>(&'a [u8]);
impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let (v, rest) = self.0.split_at_checked(n).ok_or_else(bad)?;
        self.0 = rest;
        Ok(v)
    }
    fn uint(&mut self) -> Result<usize> {
        let mut n = 0;
        // Every length, flag and count in this format fits the input limit.
        for shift in (0..28).step_by(7) {
            let b = self.take(1)?[0];
            n |= usize::from(b & 127) << shift;
            if b < 128 {
                if shift > 0 && b == 0 {
                    return Err(bad());
                }
                return Ok(n);
            }
        }
        Err(bad())
    }
    fn bytes(&mut self) -> Result<&'a [u8]> {
        let n = self.uint()?;
        self.take(n)
    }
    fn name(&mut self) -> Result<&'a str> {
        std::str::from_utf8(self.bytes()?).map_err(|_| bad())
    }
}
fn kernel(theorem: &[u8]) -> Result<&[u8]> {
    let key = b"--@ module Rattle-program-specs\n";
    let mut positions = theorem
        .windows(key.len())
        .enumerate()
        .filter(|(_, w)| *w == key);
    let at = positions.next().ok_or_else(bad)?.0;
    if positions.next().is_some() {
        return Err(bad());
    }
    let start = b"--@ antt-checked ";
    let pos = theorem[..at]
        .windows(start.len())
        .rposition(|w| w == start)
        .ok_or_else(bad)?;
    let mut head = BTreeMap::new();
    let mut data = &theorem[pos..];
    let len = loop {
        let p = data.iter().position(|&b| b == b'\n').ok_or_else(bad)?;
        let line = std::str::from_utf8(&data[..p])
            .map_err(|_| bad())?
            .strip_prefix("--@ ")
            .ok_or_else(bad)?;
        let (field, val) = line.split_once(' ').unwrap_or((line, ""));
        data = &data[p + 1..];
        if field == "body" {
            break val.parse::<usize>().map_err(|_| bad())?;
        }
        if field != "import" && head.insert(field, val).is_some() {
            return Err(bad());
        }
    };
    for (field, val) in [
        ("antt-checked", "98"),
        ("module", MODULE),
        ("library", MODULE),
        ("part", "0"),
        ("holes", "[]"),
        ("axioms", "[]"),
        ("reads", "complete 0 6"),
        ("shows", "6"),
    ] {
        if head.get(field) != Some(&val) {
            return Err(bad());
        }
    }
    let directory = head
        .get("directory")
        .and_then(|v| v.parse::<usize>().ok())
        .ok_or_else(bad)?;
    let end = len
        .checked_sub(directory)
        .and_then(|x| x.checked_sub(12))
        .ok_or_else(bad)?;
    data.get(..len)
        .and_then(|body| body.get(..end))
        .ok_or_else(bad)
}

struct Cluster<'a> {
    flags: usize,
    needs: Vec<&'a str>,
    lists: &'a [u8],
    items: &'a [u8],
    rows: &'a [u8],
}
pub(super) struct Module<'a>(BTreeMap<&'a str, Cluster<'a>>);
impl<'a> Module<'a> {
    pub fn parse(theorem: &'a [u8]) -> Result<Self> {
        let mut r = Reader(kernel(theorem)?);
        if r.take(4)? != b"APT3" {
            return Err(bad());
        }
        let mut all = BTreeMap::new();
        for _ in 0..r.uint()? {
            let key = r.name()?;
            let flags = r.uint()?;
            if flags & 4 != 0 {
                r.take(32)?;
            }
            let mut raw = Reader(r.bytes()?);
            let mut needs = Vec::new();
            while !raw.0.is_empty() {
                needs.push(raw.name()?)
            }
            let c = Cluster {
                flags,
                needs,
                lists: r.bytes()?,
                items: r.bytes()?,
                rows: r.bytes()?,
            };
            if flags > 15 || all.insert(key, c).is_some() {
                return Err(bad());
            }
        }
        if !r.0.is_empty()
            || all
                .values()
                .flat_map(|c| &c.needs)
                .any(|n| !all.contains_key(n))
        {
            return Err(bad());
        }
        Ok(Self(all))
    }
    pub fn declaration(&self, name: &str, kind: &str) -> Result<Value> {
        let key = format!("{MODULE}.{name}");
        let c = self.0.get(key.as_str()).ok_or_else(bad)?;
        let rows: Value = serde_json::from_slice(c.rows).map_err(|_| bad())?;
        let row = &rows["globals"][0];
        let k = if kind == "theorems" { "sealed" } else { "def" };
        if c.flags & 1 != 0
            || !c.items.starts_with(b"ATB2")
            || row["axiom"] != false
            || row["kernel"][k] != key
        {
            return Err(Problem(3, "UNCHECKED_DEPENDENCY", key));
        }
        let mut r = Reader(c.lists);
        if r.uint()? != 1 || r.name()? != name {
            return Err(bad());
        }
        let whole = hex::encode(r.take(32)?);
        let more = r.uint()?;
        if more > 2 {
            return Err(bad());
        }
        r.take(32 * more)?;
        let mut outside = BTreeMap::new();
        for _ in 0..r.uint()? {
            let module = r.name()?;
            for _ in 0..r.uint()? {
                let symbol = format!("{module}{}", r.name()?);
                if outside.insert(symbol, hex::encode(r.take(32)?)).is_some() {
                    return Err(bad());
                }
            }
        }
        if c.flags & 8 == 0 && !r.0.is_empty() {
            return Err(bad());
        }
        let mut closure = BTreeSet::new();
        let mut todo = c.needs.clone();
        while let Some(dep) = todo.pop() {
            if closure.insert(dep) {
                todo.extend(&self.0[dep].needs)
            }
        }
        Ok(
            json!({"kernel":row["kernel"],"whole":whole,"itemsSha256":digest(c.items),
            "needs":c.needs,"transitiveNeeds":closure,"external":outside}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_decoy_symbols_and_invalid_lengths() {
        assert!(
            Module::parse(b"\x10specs.first_send\n--@ module Rattle-program-specs\nAPT3").is_err()
        );
        for v in [&b"\x80"[..], b"\x81\0", b"\xff\xff\xff\xff\x01"] {
            assert!(Reader(v).uint().is_err())
        }
        assert!(Reader(b"\x0fabc").bytes().is_err());
    }
}
