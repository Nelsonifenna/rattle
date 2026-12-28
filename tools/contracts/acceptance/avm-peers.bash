# Source after avm-start.bash. Both receivers share an account ID.
: "${addr:?Source avm-start.bash before avm-peers.bash}"
stand inspect > registry.json
package=$(jq -er '.registry_entries[]|select(.key[:2]=="01")|.key[2:]' registry.json)
selection=$(jq -er '.registry_entries[]|select(.key[:2]=="02")|.key[2:]' registry.json)
deploy=(--package-id "$package" --selected-code-id "$selection" --salt-hex 77632d72656d6f7465
    --owner-id "$owner" --identity developer --init-json null --block-time 1800000000
    --created-at 1800000000 --expire-at 1800003600 --fuel-fee-shells 1000)
stand deploy --quote-address "${deploy[@]}" > remote-quote.json
remote=$(jq -er .address remote-quote.json)
stand fund-user --address "$remote" --shells 20000 > remote-fund.json
stand deploy "${deploy[@]}" >remote-deploy.json
# The account identifier excludes the DApp. Deploy the same receiver selection
# and salt inside the sender's DApp, using the account ID from the quoted deploy.
local_peer="${addr%:*}:${remote#*:}"
stand fund-user --address "$local_peer" --shells 20000 > local-fund.json
payload=$(python3 - "$local_peer" "$owner" <<'PY'
import json
from pathlib import Path
import struct
import sys
entries = json.loads(Path("registry.json").read_bytes())["registry_entries"]
selection, = (bytes.fromhex(r["value"][:256]) for r in entries if r["key"].startswith("02"))
header = bytearray(288)
header[:4] = b"ACDP"
header[8:136] = selection
header[136:168] = bytes.fromhex(sys.argv[2])
# BLAKE3 of empty init data
header[168:200] = bytes.fromhex("af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262")
salt = b"wc-remote"
struct.pack_into("<H", header, 266, len(salt))
print(json.dumps("0x" + sys.argv[1].replace(":", "") + (header + salt).hex()))
PY
)
stand call --address "$addr" --method route.deploy --args-json "$payload" --identity developer \
  --extra-currencies '' --fuel-fee-shells 1000 --block-time 1800000000 --created-at 1800000000 \
  --expire-at 1800003600 >local-deploy.json
