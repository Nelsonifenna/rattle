// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
const `fee::min_tons_for_storage` = 40000000
const `fee::claim_asset_reserves` = 30000000

const `fee::user_upgrade` = 60000000

const `fee::incoming_asset` = 45000000
const `fee::supply_user` = 30000000
const `fee::supply_success` = 23000000
const `fee::supply_fail` = 20000000

const `fee::withdraw_master` = 30000000
const `fee::withdraw_user` = 30000000
const `fee::withdraw_collateralized` = 35000000
const `fee::withdraw_success` = 30000000

const `fee::liquidate_master` = 30000000
const `fee::liquidate_user` = 40000000
const `fee::liquidate_unsatisfied` = 30000000
const `fee::liquidate_satisfied` = 45000000
const `fee::liquidate_success` = 30000000
const `fee::liquidate_fail` = 30000000

const `fee::supply_withdraw_master` = 45000000
const `fee::supply_withdraw_user` = 30000000
const `fee::supply_withdraw_unsatisfied` = 30000000
const `fee::supply_withdraw_satisfied` = 45000000
const `fee::supply_withdraw_fail` = 30000000
const `fee::supply_withdraw_success` = 30000000

const `fee::revert_call` = 35000000

const `fee::jetton_transfer` = 50000000
const `fee::unfinished_runtime_gas` = 5000000
const `fee::repay_remainings_tx` = `fee::jetton_transfer` + 1
