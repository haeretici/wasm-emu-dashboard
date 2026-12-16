#ifndef PSX_TRACE_H
#define PSX_TRACE_H

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define PSX_TRACE_CDL_EXEC  0x01u
#define PSX_TRACE_CDL_DATA  0x02u
#define PSX_TRACE_EDGES     0x04u
#define PSX_TRACE_WATCH     0x08u

#define PSX_CDL_EXEC        0x01u
#define PSX_CDL_ENTRY       0x02u
#define PSX_CDL_BR_TAKEN    0x04u
#define PSX_CDL_BR_FALL     0x08u
#define PSX_CDL_READ        0x10u
#define PSX_CDL_WRITE       0x20u
#define PSX_CDL_DMA         0x40u
#define PSX_CDL_OVERWRITTEN 0x80u

#define PSX_WATCH_EXEC  1u
#define PSX_WATCH_READ  2u
#define PSX_WATCH_WRITE 4u
#define PSX_WATCH_DMA   8u

#define PSX_CDL_SIZE          0x200000u
#define PSX_INDIRECT_EDGE_CAP 4096u
#define PSX_WATCH_EVENT_CAP   4096u
#define PSX_WATCHPOINT_CAP    16u

typedef struct {
    uint32_t from_pc;   /* KSEG0-normalized jump/call site (0 = empty slot) */
    uint32_t to_pc;     /* KSEG0-normalized destination VA */
    uint32_t count;     /* Saturating hit counter (bit 31: 1 = JALR call) */
} PsxIndirectEdge;

typedef struct {
    uint32_t frame;
    uint32_t pc;
    uint32_t ra;
    uint32_t addr;
    uint32_t value;
    uint32_t a0;
    uint16_t kind;      /* 1 = EXEC, 2 = READ, 4 = WRITE, 8 = DMA */
    uint16_t width;     /* Access width in bytes (1, 2, 4) */
    uint32_t reserved;  /* Keep each record 32 bytes so the ring is 128 KB */
} PsxWatchEvent;

typedef struct {
    uint32_t pc;
    uint32_t hi;
    uint32_t lo;
    uint32_t gpr[32];
} PsxRegsSnapshot;

/* Global zero check used by the interpreter hot path. */
extern uint32_t psx_trace_flags;

struct psxRegisters;

void psx_trace_on_frame(void);
void psx_trace_exec(struct psxRegisters *regs, uint32_t pc, uint32_t code);
void psx_trace_branch(struct psxRegisters *regs, uint32_t target_pc, int taken);
void psx_trace_mem_read(struct psxRegisters *regs, uint32_t addr,
                        uint32_t width, uint32_t value);
void psx_trace_mem_write(struct psxRegisters *regs, uint32_t addr,
                         uint32_t width, uint32_t value);
void psx_trace_dma_write(uint32_t addr, uint32_t size);

uint8_t *get_active_cdl_ptr(void);
int get_active_cdl_size(void);
void psx_trace_set_flags(uint32_t flags);
uint32_t psx_trace_get_flags(void);
void psx_trace_reset(void);
uint32_t psx_trace_get_frame(void);
uint32_t psx_trace_get_overlay_epoch(void);
const void *psx_trace_get_regs_snapshot(void);
const PsxIndirectEdge *psx_trace_get_edges_ptr(void);
int psx_trace_get_edges_cap(void);
int psx_trace_set_watch(int slot, uint32_t va_start, uint32_t va_end,
                        uint32_t kind_mask);
void psx_trace_clear_watches(void);
const PsxWatchEvent *psx_trace_get_events_ptr(void);
/* Monotonic write counter; the current ring slot is the count modulo 4096. */
uint32_t psx_trace_get_events_write_idx(void);

#ifdef __cplusplus
}
#endif

#endif
