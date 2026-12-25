//! Bounded WC JSON. RPC and guest bytes stay opaque until the adapter decodes them.
use crate::{Result, incomplete, input};
use serde::de::{Deserialize, Deserializer, Error, MapAccess, SeqAccess, Visitor};
use serde_json::{Map, Value};
use std::{fmt, path::Path};

struct Field<const PROVIDER: bool>(Value);
impl<'de, const PROVIDER: bool> Deserialize<'de> for Field<PROVIDER> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> std::result::Result<Self, D::Error> {
        d.deserialize_any(Fields::<PROVIDER>)
    }
}
struct Fields<const PROVIDER: bool>;
impl<'de, const PROVIDER: bool> Visitor<'de> for Fields<PROVIDER> {
    type Value = Field<PROVIDER>;
    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str("WC JSON with unique keys and safe nonnegative indices")
    }
    fn visit_map<A: MapAccess<'de>>(
        self,
        mut input: A,
    ) -> std::result::Result<Field<PROVIDER>, A::Error> {
        let mut map = Map::new();
        while let Some(k) = input.next_key::<String>()? {
            if map.contains_key(&k) {
                return Err(A::Error::custom("duplicate key"));
            }
            if map.len() >= 8192 {
                return Err(A::Error::custom("object limit"));
            }
            map.insert(k, input.next_value::<Field<PROVIDER>>()?.0);
        }
        Ok(Field(Value::Object(map)))
    }
    fn visit_seq<A: SeqAccess<'de>>(
        self,
        mut input: A,
    ) -> std::result::Result<Field<PROVIDER>, A::Error> {
        let mut a = Vec::new();
        while let Some(v) = input.next_element::<Field<PROVIDER>>()? {
            if a.len() >= 65536 {
                return Err(A::Error::custom("array limit"));
            }
            a.push(v.0);
        }
        Ok(Field(Value::Array(a)))
    }
    fn visit_str<E: Error>(self, s: &str) -> std::result::Result<Field<PROVIDER>, E> {
        Ok(Field(s.into()))
    }
    fn visit_u64<E: Error>(self, n: u64) -> std::result::Result<Field<PROVIDER>, E> {
        if n > 9_007_199_254_740_991 {
            if PROVIDER {
                return Ok(Field(n.to_string().into()));
            }
            return Err(E::custom("unsafe JSON integer"));
        }
        Ok(Field(n.into()))
    }
    // Protocol configuration may carry ratios. Never read them as WC indices or amounts.
    fn visit_f64<E: Error>(self, n: f64) -> std::result::Result<Field<PROVIDER>, E> {
        if PROVIDER && n.is_finite() {
            return Ok(Field(Value::from(n)));
        }
        Err(E::custom("floating point number"))
    }
    fn visit_i64<E: Error>(self, n: i64) -> std::result::Result<Field<PROVIDER>, E> {
        if PROVIDER {
            return Ok(Field(Value::from(n)));
        }
        Err(E::custom("negative integer"))
    }
    fn visit_unit<E: Error>(self) -> std::result::Result<Field<PROVIDER>, E> {
        Ok(Field(Value::Null))
    }
    fn visit_bool<E: Error>(self, b: bool) -> std::result::Result<Field<PROVIDER>, E> {
        Ok(Field(b.into()))
    }
}

pub fn parse(bytes: &[u8]) -> Result<Value> {
    if bytes.len() as u64 > input::BYTE_LIMIT {
        return Err(incomplete("JSON byte limit"));
    }
    serde_json::from_slice::<Field<false>>(bytes)
        .map(|v| v.0)
        .map_err(|e| incomplete(format!("Invalid WC JSON: {e}")))
}
pub fn provider(bytes: &[u8]) -> Result<Value> {
    if bytes.len() as u64 > input::BYTE_LIMIT {
        return Err(incomplete("Provider payload limit"));
    }
    serde_json::from_slice::<Field<true>>(bytes)
        .map(|v| v.0)
        .map_err(|e| incomplete(format!("Provider JSON: {e}")))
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
