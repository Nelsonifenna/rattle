//! Correlate queue observations. Identical message bytes may occur more than once.
use super::{amount, array, currency, ordinary, text};
use crate::{Result, incomplete};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy)]
struct Occurrence<'a> {
    block: &'a Value,
    index: usize,
    row: &'a Value,
}
impl Occurrence<'_> {
    fn evidence(&self) -> Value {
        json!({"block":self.block["blockId"],"queueIndex":self.index,"location":self.row["location"],
            "position":self.row["position"],"routingView":self.block["routingViewId"],
            "configHash":self.block["configHash"],"providerThread":self.block["providerThread"]})
    }
}
struct Message<'a> {
    observations: Vec<Occurrence<'a>>,
    sent: Option<Occurrence<'a>>,
    received: Option<Occurrence<'a>>,
    scope: &'static str,
}

impl<'a> Message<'a> {
    fn group(rows: Vec<Occurrence<'a>>) -> Self {
        let (sent, received, scope) = match rows.as_slice() {
            [one] if one.row["location"] == "same-block" => (Some(*one), Some(*one), "same-block"),
            [one] if one.row["location"] == "produced" => (Some(*one), None, "produced-only"),
            [one] if one.row["location"] == "consumed" => (None, Some(*one), "consumed-only"),
            [a, b] if a.block["blockId"] != b.block["blockId"] => {
                let (p, c) = if a.row["location"] == "produced" {
                    (a, b)
                } else {
                    (b, a)
                };
                // Require a complementary pair with identical message data. The provider
                // can supply unrelated blocks, so a link remains relative to these bytes.
                let fields = [
                    "source",
                    "destination",
                    "value",
                    "method",
                    "handler",
                    "callback",
                    "reserveShells",
                    "bodyBytes",
                    "bodySha256",
                    "deploy",
                    "vmCredit",
                ];
                if p.row["location"] == "produced"
                    && c.row["location"] == "consumed"
                    && fields.iter().all(|k| p.row[k] == c.row[k])
                {
                    (Some(*p), Some(*c), "produced-consumed")
                } else {
                    (None, None, "ambiguous")
                }
            }
            _ => (None, None, "ambiguous"),
        };
        Self {
            sent,
            received,
            scope,
            observations: rows,
        }
    }
    fn evidence(&self) -> Vec<Value> {
        self.observations.iter().map(Occurrence::evidence).collect()
    }
    fn row(&self) -> &Value {
        self.observations[0].row
    }

    fn accepts(&self, reply: &Self) -> bool {
        let call = self.row();
        let cb = reply.row();
        if self.scope == "ambiguous"
            || reply.scope == "ambiguous"
            || call["handler"].is_null()
            || cb["callback"]["cause"] != call["messageId"]
            || cb["method"] != call["handler"]
            || cb["callback"]["account"] != call["source"]
            || cb["destination"] != call["source"]
            || cb["source"] != call["destination"]
        {
            return false;
        }
        if let Some(call) = self.received {
            // The consuming block lists every local and outbound message.
            let Some(reply) = reply.sent else {
                return false;
            };
            if call.block["blockId"] != reply.block["blockId"] {
                return false;
            }
            if call.row["location"] == "same-block" && reply.row["location"] == "same-block" {
                return call.row["position"]["consumer"] == reply.row["position"]["producer"];
            }
        }
        true
    }
}

// Compare the two payloads, keeping an absent ECC entry distinct from an explicit zero.
// Neither the request reserve nor the callback budget belongs in the transferred value.
fn values(request: &Value, reply: &Value) -> Result<Vec<Value>> {
    let mut coins = BTreeMap::new();
    for (i, message) in [request, reply].iter().enumerate() {
        for coin in array(message, "value")? {
            coins.entry(currency(coin)?).or_insert([None, None])[i] = Some(amount(coin, "amount")?);
        }
    }
    Ok(coins.into_iter().map(|(id,[sent,returned])|{
        let a=sent.unwrap_or(0);
        let b=returned.unwrap_or(0);
        json!({"currencyId":id,"request":sent.map(|n|n.to_string()),"callback":returned.map(|n|n.to_string()),
            "moreIn":if a>b{"request"}else if b>a{"callback"}else{"neither"},
            "difference":a.abs_diff(b).to_string()})
    }).collect())
}

// A deploy may request a reply. Its economics stay outside the ordinary call ledger.
fn is_request(row: &Value) -> bool {
    ordinary(row)
        || (row["deploy"] == true
            && row["vmCredit"] == false
            && row["callback"].is_null()
            && !row["handler"].is_null())
}

pub(super) fn analyze(history: &Value) -> Result<Value> {
    let actors = array(&history["source"], "receivers")?
        .iter()
        .map(|r| {
            r.as_str()
                .ok_or_else(|| incomplete("Missing history receiver"))
        })
        .collect::<Result<BTreeSet<_>>>()?;
    let mut by_id = BTreeMap::<_, Vec<_>>::new();
    for block in array(history, "blockAssertions")? {
        for (index, row) in array(block, "queueInternal")?.iter().enumerate() {
            if actors.contains(text(row, "source")?) || actors.contains(text(row, "destination")?) {
                by_id
                    .entry(text(row, "messageId")?)
                    .or_default()
                    .push(Occurrence { block, index, row });
            }
        }
    }
    let messages = by_id
        .into_iter()
        .map(|(id, rows)| (id, Message::group(rows)))
        .collect::<BTreeMap<_, _>>();
    let mut replies: BTreeMap<&str, Vec<&Message>> = BTreeMap::new();
    let mut gaps = vec![];
    for (id, m) in &messages {
        let row = m.row();
        let code = match m.scope {
            "ambiguous" => Some("AMBIGUOUS_MESSAGE"),
            "produced-only" => Some("DELIVERY_UNOBSERVED"),
            "consumed-only" => Some("ORIGIN_UNOBSERVED"),
            _ => None,
        };
        if let Some(code) = code {
            gaps.push(json!({"code":code,"messageId":id,"evidence":m.evidence()}));
        }
        if !row["callback"].is_null() {
            let cause = text(&row["callback"], "cause")?;
            if !messages
                .get(cause)
                .is_some_and(|request| is_request(request.row()))
            {
                gaps.push(json!({"code":"CALLBACK_CAUSE_UNOBSERVED","messageId":id,"cause":cause,"evidence":m.evidence()}));
            } else {
                replies.entry(cause).or_default().push(m);
            }
        }
    }
    let mut calls = vec![];
    let mut linked = 0;
    let mut same_dapp = 0;
    let mut pairs = 0;
    for (id, request) in &messages {
        let row = request.row();
        if !is_request(row) {
            continue;
        }
        if row["sameDapp"] == true {
            same_dapp += 1;
        }
        if request.scope == "produced-consumed" {
            pairs += 1;
        }
        let candidates = replies.remove(id).unwrap_or_default();
        let callback = match candidates.as_slice() {
            [] if row["handler"].is_null() => Value::Null,
            [reply] if request.accepts(reply) => {
                linked += 1;
                let r = reply.row();
                json!({"messageId":r["messageId"],"delivery":reply.scope,"remoteStatus":r["callback"]["status"],
                       "bodyBytes":r["bodyBytes"],"bodySha256":r["bodySha256"],
                       "method":r["method"],"value":r["value"],"reserveShells":r["reserveShells"],
                       "bothDelivered":request.received.is_some() && reply.received.is_some(),
                       "values":values(row,r)?,
                       "handlerOutcome":"unknown","evidence":reply.evidence()})
            }
            _ => {
                let code = if candidates.is_empty() {
                    "CALLBACK_UNOBSERVED"
                } else {
                    "CALLBACK_LINK_AMBIGUOUS"
                };
                gaps.push(
                    json!({"code":code,"messageId":id,"candidates":candidates.iter()
                    .map(|reply|&reply.row()["messageId"]).collect::<Vec<_>>()}),
                );
                Value::Null
            }
        };
        calls.push(
            json!({"messageId":id,"source":row["source"],"destination":row["destination"],
            "sameDapp":row["sameDapp"],"deploy":row["deploy"],"method":row["method"],"handler":row["handler"],
            "reserveShells":row["reserveShells"],"value":row["value"],"delivery":request.scope,
            "bodyBytes":row["bodyBytes"],"bodySha256":row["bodySha256"],
            "callback":callback,"evidence":request.evidence(),"activePartition":"unknown",
            "terminalStatus":"unknown"}),
        );
    }
    Ok(
        json!({"counts":{"calls":calls.len(),"sameDapp":same_dapp,"paired":pairs,"callbacks":linked,
        "gaps":gaps.len()},"calls":calls,"gaps":gaps,"trust":"relative-to-supplied-blocks"}),
    )
}
