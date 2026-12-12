/*
 * Sensor hub demo: storage and NVM interfaces.
 * Original sample code written for the Call Map screenshots.
 *
 * Two structs both have a readFxn field. They are different dispatch
 * fields, so their implementations must never be mixed.
 */
#ifndef STORAGE_H
#define STORAGE_H

#include <stddef.h>
#include <stdint.h>

typedef struct Storage_Fxns {
    int (*open)(void *ctx);
    int (*readFxn)(void *ctx, uint32_t addr, uint8_t *buf, size_t n);
    int (*writeFxn)(void *ctx, uint32_t addr, const uint8_t *buf, size_t n);
} Storage_Fxns;

typedef struct Storage_Config {
    const Storage_Fxns *fxns;
    void *ctx;
    uint32_t block_size;
} Storage_Config;

typedef struct Nvm_Fxns {
    int (*readFxn)(void *ctx, uint32_t addr, uint8_t *buf, size_t n);
    int (*eraseFxn)(void *ctx, uint32_t addr);
} Nvm_Fxns;

typedef struct Nvm_Config {
    const Nvm_Fxns *fxns;
    void *ctx;
    uint32_t page_size;
} Nvm_Config;

/* implementations, one table per device */
extern const Storage_Fxns gNorFxns;
extern const Storage_Fxns gNandFxns;
extern const Nvm_Fxns gNvmI2cFxns;

/* storage.c */
int Storage_read(void *handle, uint32_t addr, uint8_t *buf, size_t n);
int Nvm_read(void *handle, uint32_t addr, uint8_t *buf, size_t n);

#endif /* STORAGE_H */
