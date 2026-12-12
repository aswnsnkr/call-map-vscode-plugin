/*
 * Sensor hub demo: shared declarations.
 * Original sample code written for the Call Map screenshots.
 */
#ifndef HUB_H
#define HUB_H

#include <stddef.h>
#include <stdint.h>

#include "storage/storage.h"

typedef enum {
    MODE_IDLE = 0,
    MODE_A,
    MODE_B,
    MODE_C,
    MODE_D
} HubMode;

typedef enum {
    TASK_LOW = 0,
    TASK_HIGH
} TaskId;

/* main.c */
void Hub_init(void);
int Hub_process(HubMode mode, uint32_t value);
void Hub_service(void *arg);
int Hub_ready(void);
int Hub_filter(uint32_t v);
uint32_t Hub_checksum(const uint32_t *buf, size_t n);
void Hub_notify(int status);
int Hub_persist(uint32_t addr);

/* core/scheduler.c */
void Sched_init(void);
int Sched_post(TaskId task);
void Sched_run(void);

/* drivers/uart/driver.c */
int Uart_send(const uint32_t *buf, size_t n);

/* drivers/spi/driver.c */
int Spi_transfer(const uint32_t *buf, size_t n);

#endif /* HUB_H */
