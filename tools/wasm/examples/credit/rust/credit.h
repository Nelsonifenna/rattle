#ifndef RATTLE_CREDIT_H
#define RATTLE_CREDIT_H
#include <stdint.h>
typedef struct Credit Credit;
typedef uint64_t (*Limit)(uint64_t account);
Credit *credit_open(const char *path, Limit limit);
int credit_apply(Credit *guest, uint64_t account, uint64_t balance, uint64_t amount, uint64_t *result);
void credit_close(Credit *guest);
#endif
