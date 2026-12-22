// Port of evaafi/contracts at d9138cb under BUSL-1.1, see LICENSE.md
fun slice.load_op_code(mutate self): int {
    return self.loadUint(32);
}

fun builder.store_op_code(self, op_code: int): builder {
    var result = self;
    return result.storeUint(op_code, 32);
}

fun builder.store_price(self, price: int): builder {
    var result = self;
    return result.storeUint(price, 64);
}

fun slice.load_price(mutate self): int {
    return self.loadUint(64);
}

fun builder.store_address_hash(self, address_hash: int): builder {
    var result = self;
    return result.storeUint(address_hash, 256);
}

fun slice.load_address_hash(mutate self): int {
    return self.loadUint(256);
}

fun builder.store_asset_id(self, asset_id: int): builder {
    var result = self;
    return result.storeUint(asset_id, 256);
}

fun slice.load_asset_id(mutate self): int {
    return self.loadUint(256);
}

fun builder.store_amount(self, amount: int): builder {
    var result = self;
    return result.storeUint(amount, 64);
}

fun slice.load_amount(mutate self): int {
    return self.loadUint(64);
}

fun builder.store_balance(self, balance: int): builder {
    var result = self;
    return result.storeUint(balance, 64);
}

fun slice.load_balance(mutate self): int {
    return self.loadUint(64);
}

fun builder.store_sb_rate(self, sb_rate: int): builder {
    var result = self;
    return result.storeUint(sb_rate, 64);
}

fun slice.load_sb_rate(mutate self): int {
    return self.loadUint(64);
}

fun builder.store_principal(self, principal: int): builder {
    var result = self;
    return result.storeInt(principal, 64);
}

fun slice.load_principal(mutate self): int {
    return self.loadInt(64);
}

fun preload_principal(cs: slice): int {
    return cs.preloadInt(64);
}

fun builder.store_timestamp(self, timestamp: int): builder {
    var result = self;
    return result.storeUint(timestamp, 32);
}

fun slice.load_timestamp(mutate self): int {
    return self.loadUint(32);
}

fun slice.load_bool_ext(mutate self): int {
    return self.loadInt(2);
}

fun builder.store_tracking_index(self, tracking_index: int): builder {
    var result = self;
    return result.storeUint(tracking_index, 64);
}

fun slice.load_tracking_index(mutate self): int {
    return self.loadUint(64);
}

fun preload_tracking_index(cs: slice): int {
    return cs.preloadUint(64);
}
