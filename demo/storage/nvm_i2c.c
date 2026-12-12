/*
 * Sensor hub demo: I2C EEPROM driver (designated table).
 * Original sample code written for the Call Map screenshots.
 */
#include "storage.h"

static int NvmI2c_read(void *ctx, uint32_t addr, uint8_t *buf, size_t n)
{
    (void)ctx;
    (void)addr;
    (void)buf;
    return (int)n;
}

static int NvmI2c_erase(void *ctx, uint32_t addr)
{
    (void)ctx;
    (void)addr;
    return 0;
}

const Nvm_Fxns gNvmI2cFxns = {
    .readFxn = NvmI2c_read,
    .eraseFxn = NvmI2c_erase,
};
