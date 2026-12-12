/*
 * Sensor hub demo: SPI transfer path.
 * Original sample code written for the Call Map screenshots.
 * Note: this file and drivers/uart/driver.c share the file name driver.c on purpose.
 */
#include "hub.h"

#define SPI_MAX_WORDS 16u

static uint32_t g_shift[SPI_MAX_WORDS];
static size_t g_busy;

static void Driver_reset(void)
{
    g_busy = 0u;
}

static uint32_t Spi_exchange(uint32_t out)
{
    uint32_t in = ~out;

    g_busy++;
    return in;
}

int Spi_transfer(const uint32_t *buf, size_t n)
{
    size_t i;

    if (buf == NULL || n > SPI_MAX_WORDS) {
        Driver_reset();
        return -1;
    }

    for (i = 0u; i < n; i++) {
        g_shift[i] = Spi_exchange(buf[i]);
    }

    if (g_busy == 0u) {
        return -2;
    }
    return (int)n;
}
