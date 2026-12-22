#include <iostream>
#include <memory>
#include <stdexcept>
extern "C" {
#include "rust/credit.h"
}

static uint64_t limit(uint64_t account) { return account == 7 ? 100 : 0; }

int main(int argc, char **argv) {
    if (argc != 2) return 2;
    std::unique_ptr<Credit, decltype(&credit_close)> guest(credit_open(argv[1], limit), credit_close);
    if (!guest) return 1;
    auto apply = [&](uint64_t account, uint64_t balance, uint64_t amount) {
        uint64_t result;
        if (credit_apply(guest.get(), account, balance, amount, &result))
            throw std::runtime_error("credit failed");
        std::cout << result << '\n';
        return result;
    };
    uint64_t balance = 0;
    for (auto amount : {60, 50, 40}) balance = apply(7, balance, amount);
    apply(8, 0, 1);
}
