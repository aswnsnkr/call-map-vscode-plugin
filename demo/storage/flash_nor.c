/*
 * Sensor hub demo: NOR flash driver (designated table).
 * Original sample code written for the Call Map screenshots.
 */
#include "storage.h"

static int Nor_open(void *ctx)
{
    (void)ctx;
    return 0;
}

static int Nor_read(void *ctx, uint32_t addr, uint8_t *buf, size_t n)
{
    (void)ctx;
    (void)addr;
    (void)buf;
    return (int)n;
}

static int Nor_write(void *ctx, uint32_t addr, const uint8_t *buf, size_t n)
{
    (void)ctx;
    (void)addr;
    (void)buf;
    return (int)n;
}

const Storage_Fxns gNorFxns = {
    .open = Nor_open,
    .readFxn = Nor_read,
    .writeFxn = Nor_write,
};
