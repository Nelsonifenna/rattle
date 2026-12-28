: "${addr:?Source avm-start.bash before avm-remote.bash}"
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
