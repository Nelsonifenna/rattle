enum CreditError: Error {
    case load, call
}

func limit(_ account: UInt64) -> UInt64 {
    account == 7 ? 100 : 0
}

guard CommandLine.arguments.count == 2,
      let guest = credit_open(CommandLine.arguments[1], limit) else {
    throw CreditError.load
}
defer { credit_close(guest) }

func apply(_ account: UInt64, _ balance: UInt64, _ amount: UInt64) throws -> UInt64 {
    var result: UInt64 = 0
    guard credit_apply(guest, account, balance, amount, &result) == 0 else {
        throw CreditError.call
    }
    print(result)
    return result
}

var balance: UInt64 = 0
for amount: UInt64 in [60, 50, 40] {
    balance = try apply(7, balance, amount)
}
_ = try apply(8, 0, 1)
