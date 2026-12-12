/*
 * Sensor hub demo: entry point and the root function Hub_process.
 * Original sample code written for the Call Map screenshots.
 */
#include "hub.h"

#define HUB_SAMPLE_COUNT 8u

static uint32_t g_samples[HUB_SAMPLE_COUNT];
static uint32_t g_ready_polls;

void Hub_init(void)
{
    uint32_t i;

    for (i = 0u; i < HUB_SAMPLE_COUNT; i++) {
        g_samples[i] = 0u;
    }
    g_ready_polls = 0u;
    Sched_init();
}

int Hub_ready(void)
{
    g_ready_polls++;
    return g_ready_polls > 3u;
}

int Hub_filter(uint32_t v)
{
    if (v & 1u) {
        return (int)(v >> 1);
    }
    return (int)v;
}

uint32_t Hub_checksum(const uint32_t *buf, size_t n)
{
    uint32_t sum = 0u;
    size_t i;

    for (i = 0u; i < n; i++) {
        sum += buf[i];
    }
    return sum;
}

void Hub_notify(int status)
{
    if (status > 100) {
        Sched_post(TASK_HIGH);
    }
}

int Hub_process(HubMode mode, uint32_t value)
{
    int status = 0;
    uint32_t i;

    if (value == 0u) {
        status = -1;
    } else if (value < 16u) {
        status = Hub_filter(value);
    } else if (value < 256u) {
        status = Hub_filter(value >> 2);
        Sched_post(TASK_LOW);
    } else {
        status = -2;
        Sched_post(TASK_HIGH);
    }

    switch (mode) {
    case MODE_A:
    case MODE_B:
        Uart_send(&g_samples[0], 4u);
        break;
    case MODE_C:
        Spi_transfer(&g_samples[1], 2u);
        /* fall through */
    case MODE_D:
        status += (int)Hub_checksum(g_samples, HUB_SAMPLE_COUNT);
        break;
    default:
        status = -3;
        break;
    }

    for (i = 0u; i < HUB_SAMPLE_COUNT; i++) {
        if (g_samples[i] > value) {
            Uart_send(&g_samples[i], 1u);
        }
    }

    while (Hub_ready() == 0) {
        Sched_run();
    }

#ifdef USE_DMA
    if (status == 0) {
        Spi_transfer(g_samples, HUB_SAMPLE_COUNT);
    }
#else
    Uart_send(g_samples, 1u);
#endif

    Hub_notify(status);
    return status;
}

void Hub_service(void *arg)
{
    (void)arg;
    Hub_process(MODE_B, g_samples[0]);
}

int main(void)
{
    Hub_init();
    if (Hub_process(MODE_A, 42u) < 0) {
        return 1;
    }
    return 0;
}

/* Storage and NVM access, appended for the function-pointer examples. */
static Storage_Config g_nor_storage = { .fxns = &gNorFxns, .ctx = NULL, .block_size = 512u };
static Nvm_Config g_nvm_config = { .fxns = &gNvmI2cFxns, .ctx = NULL, .page_size = 64u };

int Hub_persist(uint32_t addr)
{
    uint8_t buf[8];
    int rc = Storage_read(&g_nor_storage, addr, buf, sizeof buf);

    rc += Nvm_read(&g_nvm_config, addr, buf, sizeof buf);
    if (rc < 0) {
        return rc;
    }
    Hub_notify(rc);
    return rc;
}
