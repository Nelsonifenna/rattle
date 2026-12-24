//! Bounded WC JSON. RPC and guest bytes stay opaque until the adapter decodes them.
use crate::{Result, incomplete, input};
use serde::de::{Deserialize, Deserializer, Error, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Value};
use std::{fmt, path::Path};

struct Field(Value);
impl<'de> Deserialize<'de> for Field {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        d.deserialize_any(Fields)
    }
}
struct Fields;
impl<'de> Visitor<'de> for Fields {
    type Value = Field;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("WC JSON with unique keys and safe nonnegative indices")
    }
    fn visit_map<A: MapAccess<'de>>(self, mut input: A) -> std::result::Result<Field, A::Error> {
        let mut map = Map::new();
        while let Some(k) = input.next_key::<String>()? {
            if map.contains_key(&k) {
                return Err(A::Error::custom("duplicate key"));
            }
            if map.len() >= 8192 {
                return Err(A::Error::custom("object limit"));
            }
            map.insert(k, input.next_value::<Field>()?.0);
        }
        Ok(Field(Value::Object(map)))
    }
    fn visit_seq<A: SeqAccess<'de>>(self, mut input: A) -> std::result::Result<Field, A::Error> {
        let mut a = Vec::new();
        while let Some(v) = input.next_element::<Field>()? {
            if a.len() >= 65536 {
                return Err(A::Error::custom("array limit"));
            }
            a.push(v.0);
        }
        Ok(Field(Value::Array(a)))
    }
    fn visit_str<E: Error>(self, s: &str) -> std::result::Result<Field, E> {
        Ok(Field(s.into()))
    }
    fn visit_u64<E: Error>(self, n: u64) -> std::result::Result<Field, E> {
        if n > 9_007_199_254_740_991 {
            return Err(E::custom("unsafe JSON integer"));
        }
        Ok(Field(n.into()))
    }
    fn visit_unit<E: Error>(self) -> std::result::Result<Field, E> {
        Ok(Field(Value::Null))
    }
    fn visit_bool<E: Error>(self, b: bool) -> std::result::Result<Field, E> {
        Ok(Field(b.into()))
    }
}

pub fn parse(bytes: &[u8]) -> Result<Value> {
    if bytes.len() as u64 > input::BYTE_LIMIT {
        return Err(incomplete("JSON byte limit"));
    }
    serde_json::from_slice::<Field>(bytes)
        .map(|v| v.0)
        .map_err(|e| incomplete(format!("Invalid WC JSON: {e}")))
}
pub fn read(path: &Path) -> Result<Value> {
    parse(&input::read(path, input::BYTE_LIMIT)?)
}
pub fn decimal(v: &Value) -> Option<u128> {
    let s = v.as_str()?;
    let n = s.parse::<u128>().ok()?;
    (n.to_string() == s).then_some(n)
}

#[test]
fn rejects_aliases_and_excess_depth() {
    for s in [
        r#"{"a":{"b":1,"\u0062":1}}"#,
        "9007199254740992",
        "-1",
        "1.1",
        &"[".repeat(130),
    ] {
        assert!(parse(s.as_bytes()).is_err())
    }
    assert!(decimal(&"01".into()).is_none());
}
