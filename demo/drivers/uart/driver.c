/*
 * Sensor hub demo: UART transmit path.
 * Original sample code written for the Call Map screenshots.
 * Note: this file and drivers/spi/driver.c share the file name driver.c on purpose.
 */
#include "hub.h"

#define UART_FIFO_DEPTH 8u

static uint32_t g_fifo[UART_FIFO_DEPTH];
static size_t g_fill;
static uint32_t g_errors;

static void Driver_reset(void)
{
    g_fill = 0u;
    g_errors = 0u;
}

static int Uart_put(uint32_t word)
{
    if (g_fill >= UART_FIFO_DEPTH) {
        return -1;
    }
    g_fifo[g_fill] = word;
    g_fill++;
    return 0;
}

int Uart_send(const uint32_t *buf, size_t n)
{
    size_t i;
    int rc = 0;

    if (buf == NULL) {
        Driver_reset();
        return -1;
    }

    for (i = 0u; i < n; i++) {
        if (Uart_put(buf[i]) != 0) {
            g_errors++;
            rc = -2;
            break;
        }
    }

    if (rc != 0) {
        Driver_reset();
    }
    return rc;
}
