/*
 * Sensor hub demo: generic storage and NVM access.
 * Original sample code written for the Call Map screenshots.
 */
#include "storage.h"

int Storage_read(void *handle, uint32_t addr, uint8_t *buf, size_t n)
{
    Storage_Config *config = (Storage_Config *)handle;
    int rc = -1;

    if (config->fxns != NULL && config->fxns->readFxn != NULL) {
        rc = config->fxns->readFxn(config->ctx, addr, buf, n);
    }
    return rc;
}

int Nvm_read(void *handle, uint32_t addr, uint8_t *buf, size_t n)
{
    Nvm_Config *cfg = (Nvm_Config *)handle;
    int rc = -1;

    if (cfg->fxns != NULL) {
        rc = cfg->fxns->readFxn(cfg->ctx, addr, buf, n);
    }
    return rc;
}
