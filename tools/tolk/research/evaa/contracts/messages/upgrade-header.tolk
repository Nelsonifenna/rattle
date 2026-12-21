// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
import "../data/basic-types"

@method_id(666)
fun `user::upgrade::store_header`(
    source: builder,
    user_version: int,
    upgrade_info: dict,
    upgrade_exec: int,
): builder {
    source = (source
        .storeCoins(user_version)
        .storeMaybeRef(upgrade_info)
        .storeInt(upgrade_exec, 2));
    return source;
}

@method_id(41)
fun `user::upgrade::store_header_compat`(
    source: builder,
    user_version: int,
    upgrade_info: dict,
    upgrade_exec: int,
): builder {
    return `user::upgrade::store_header`(source, user_version, upgrade_info, upgrade_exec);
}

fun `user::upgrade::load_header`(cs: slice): (slice, (int, dict, int)) {
    var user_version: int = cs.loadCoins();
    var upgrade_info: dict = cs.loadMaybeRef();
    var upgrade_exec: int = cs.load_bool_ext();

    return (cs, (user_version, upgrade_info, upgrade_exec));
}

fun builder.writeUpgrade(self, version: int, info: dict, exec: int): builder {
    return `user::upgrade::store_header`(self, version, info, exec);
}
