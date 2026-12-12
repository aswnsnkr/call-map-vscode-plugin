/*
 * Sensor hub demo: a small task queue.
 * Original sample code written for the Call Map screenshots.
 */
#include "hub.h"

#define SCHED_QUEUE_LEN 4u

static TaskId g_queue[SCHED_QUEUE_LEN];
static uint32_t g_head;
static uint32_t g_count;
static uint32_t g_ticks;

static void Sched_tick(void)
{
    g_ticks++;
}

void Sched_init(void)
{
    g_head = 0u;
    g_count = 0u;
    g_ticks = 0u;
}

int Sched_post(TaskId task)
{
    if (g_count >= SCHED_QUEUE_LEN) {
        return -1;
    }
    g_queue[(g_head + g_count) % SCHED_QUEUE_LEN] = task;
    g_count++;
    return 0;
}

void Sched_run(void)
{
    TaskId t;

    while (g_count > 0u) {
        t = g_queue[g_head];
        g_head = (g_head + 1u) % SCHED_QUEUE_LEN;
        g_count--;

        if (t == TASK_HIGH) {
            Hub_service(NULL);
        } else {
            Sched_tick();
        }
    }
}
