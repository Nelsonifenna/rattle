import TvmLean.Validation.Oracle.Runner

open Lean TvmLean TvmLeanOracleValidate

-- cp0-arith-v1 cannot change c4 or c5
private def cellJson (c : Cell) : IO Json := do
  unless c.bits.isEmpty && c.refs.isEmpty && !c.special && c.levelMask == 0 do
    throw (IO.userError "unexpected output cell")
  return Json.mkObj [("bits", .str ""), ("refs", .arr #[])]

private def valueJson : Value → IO Json
  | .null => pure <| Json.mkObj [("null", .bool true)]
  | .int .nan => pure <| Json.mkObj [("nan", .bool true)]
  | .int (.num n) => pure <| Json.mkObj [("int", .str (toString n))]
  | _ => throw (IO.userError "unexpected stack value")

private def initialValue (s : String) : IO Value := do
  if s == "N" then return .null
  let some n := s.toInt? | throw (IO.userError "invalid integer")
  unless (IntVal.num n).signedFits257 do throw (IO.userError "integer out of range")
  return .int (.num n)

private def observe (raw : Int) (st : VmState) (steps : Nat) : IO Json := do
  let committed ← if st.cstate.committed then do
    pure <| Json.mkObj [("c4", ← cellJson st.cstate.c4), ("c5", ← cellJson st.cstate.c5)]
    else pure Json.null
  return Json.mkObj [
    ("steps", toJson steps),
    ("observation", Json.mkObj [
      ("schema", .str "tvm.observation.v1"), ("kind", .str "halt"),
      ("vmRaw", toJson raw), ("exitCode", toJson (-1 - raw)),
      ("gasConsumed", .str (toString st.gas.gasConsumed)),
      ("gasRemaining", .str (toString st.gas.gasRemaining)),
      ("stack", .arr (← st.stack.mapM valueJson)),
      ("committed", .bool st.cstate.committed),
      ("liveC4", ← cellJson st.regs.c4), ("liveC5", ← cellJson st.regs.c5),
      ("committedState", committed)
    ])
  ]

-- The zero-fuel path returns the untouched donor environment with a synthetic
-- halt code. Use only its c7 and start a fresh machine with both gas limits set
private def execute (code : Cell) (stack : Stack) (gas : Int) (fuel : Nat) : IO Json := do
  let .halt _ seed := runLean code #[] 0 | throw (IO.userError "missing environment")
  let base := VmState.initial code gas gas
  let mut st := { base with stack := stack, regs := { base.regs with c7 := seed.regs.c7 } }
  for i in [:fuel] do
    match st.step nativeHost with
    | .continue next => st := next
    | .halt raw last =>
      if raw == -1 || raw == -2 then
        let (ok, final) := last.tryCommit
        if !ok then throw (IO.userError "unexpected commit failure")
        return ← observe raw final (i+1)
      return ← observe raw last (i+1)
  return Json.mkObj [("kind", .str "cutoff"), ("steps", toJson fuel)]

def main (args : List String) : IO Unit := do
  let boc :: limit :: bound :: values := args | throw (IO.userError "expected BoC, gas and fuel")
  let .ok code := decodeCellBoc boc | throw (IO.userError "invalid BoC")
  let some gas := limit.toNat? | throw (IO.userError "invalid gas")
  let some fuel := bound.toNat? | throw (IO.userError "invalid fuel")
  let stack ← values.toArray.mapM initialValue
  let result ← execute code stack gas fuel
  IO.println result.compress
