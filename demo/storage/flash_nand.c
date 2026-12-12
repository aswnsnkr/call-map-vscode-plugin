/*
 * Sensor hub demo: NAND flash driver (positional table).
 * Original sample code written for the Call Map screenshots.
 */
#include "storage.h"

static int Nand_open(void *ctx)
{
    (void)ctx;
    return 0;
}

static int Nand_read(void *ctx, uint32_t addr, uint8_t *buf, size_t n)
{
    (void)ctx;
    (void)addr;
    (void)buf;
    return (int)(n * 2u);
}

static int Nand_write(void *ctx, uint32_t addr, const uint8_t *buf, size_t n)
{
    (void)ctx;
    (void)addr;
    (void)buf;
    return (int)n;
}

const Storage_Fxns gNandFxns = { Nand_open, Nand_read, Nand_write };
