/*
 * Opt-in telemetry for the PSX interpreter: CDL bitmap, indirect edges,
 * watchpoints, and overlay-epoch detection. Normal play keeps flags at zero.
 */
#include "trace.h"

#if defined(__EMSCRIPTEN__)
#include <emscripten/emscripten.h>
#else
#define EMSCRIPTEN_KEEPALIVE
#endif

#include <string.h>

#include "r3000a.h"

uint32_t psx_trace_flags = 0;

static uint8_t psx_cdl[PSX_CDL_SIZE];
static PsxIndirectEdge psx_edges[PSX_INDIRECT_EDGE_CAP];
static PsxWatchEvent psx_events[PSX_WATCH_EVENT_CAP];
static uint32_t psx_events_total;
static PsxRegsSnapshot psx_regs_snapshot;
static uint32_t psx_trace_frame;
static uint32_t psx_overlay_epoch;
/* The interpreter calls the hooks from the instruction path, so the current
 * PC and opcode remain valid for branch and watch hooks. */
static uint32_t psx_current_pc;
static uint32_t psx_current_code;

typedef struct {
    uint32_t active;
    uint32_t lo;
    uint32_t hi;
    uint32_t kind_mask;
} PsxWatchpoint;

static PsxWatchpoint psx_watches[PSX_WATCHPOINT_CAP];

/* Fixed layouts are read by js/psx/trace.js. */
typedef char psx_watch_event_size_check[(sizeof(PsxWatchEvent) == 32) ? 1 : -1];
typedef char psx_indirect_edge_size_check[(sizeof(PsxIndirectEdge) == 12) ? 1 : -1];
typedef char psx_regs_snapshot_size_check[(sizeof(PsxRegsSnapshot) == 140) ? 1 : -1];

static int ram_phys(uint32_t va, uint32_t *phys)
{
    if (va < 0x00800000u ||
        (va >= 0x80000000u && va < 0x80800000u) ||
        (va >= 0xa0000000u && va < 0xa0800000u)) {
        *phys = va & 0x1fffffu;
        return 1;
    }
    return 0;
}

static uint32_t canonical_va(uint32_t va)
{
    uint32_t phys;
    if (va == 0)
        return 0;
    if (ram_phys(va, &phys))
        return 0x80000000u | phys;
    return va;
}

static uint32_t kseg0_va(uint32_t va)
{
    return 0x80000000u | (va & 0x1fffffffu);
}

static void mark_entry(uint32_t target_va)
{
    uint32_t phys;
    if (ram_phys(target_va, &phys))
        psx_cdl[phys & ~3u] |= PSX_CDL_ENTRY;
}

static void push_watch_event(const psxRegisters *regs, uint32_t kind,
                             uint32_t width, uint32_t va, uint32_t value,
                             uint32_t a0)
{
    PsxWatchEvent *event = &psx_events[psx_events_total % PSX_WATCH_EVENT_CAP];

    event->frame = psx_trace_frame;
    event->pc = canonical_va(psx_current_pc);
    event->ra = canonical_va(regs ? regs->GPR.n.ra : 0);
    event->addr = canonical_va(va);
    event->value = value;
    event->a0 = a0;
    event->kind = (uint16_t)kind;
    event->width = (uint16_t)width;
    event->reserved = 0;
    psx_events_total++;
}

static void match_watches(const psxRegisters *regs, uint32_t kind,
                          uint32_t width, uint32_t va, uint32_t value,
                          uint32_t a0)
{
    uint32_t phys;
    uint32_t end_phys;
    uint32_t i;

    if (!ram_phys(va, &phys))
        return;
    end_phys = phys + width - 1u;
    for (i = 0; i < PSX_WATCHPOINT_CAP; i++) {
        const PsxWatchpoint *watch = &psx_watches[i];
        if (!watch->active || !(watch->kind_mask & kind))
            continue;
        if (phys <= watch->hi && end_phys >= watch->lo)
            push_watch_event(regs, kind, width, va, value, a0);
    }
}

static void match_dma_watches(uint32_t phys, uint32_t size)
{
    uint32_t end_phys = phys + size - 1u;
    uint32_t i;

    for (i = 0; i < PSX_WATCHPOINT_CAP; i++) {
        const PsxWatchpoint *watch = &psx_watches[i];
        uint32_t hit;
        uint32_t value = 0;

        if (!watch->active || !(watch->kind_mask & PSX_WATCH_DMA))
            continue;
        if (watch->lo > end_phys || watch->hi < phys)
            continue;
        hit = watch->lo > phys ? watch->lo : phys;
        if (psxRegs.ptrs.psxM) {
            const uint8_t *p = psxRegs.ptrs.psxM + (hit & ~3u);
            value = (uint32_t)p[0] |
                    ((uint32_t)p[1] << 8) |
                    ((uint32_t)p[2] << 16) |
                    ((uint32_t)p[3] << 24);
        }
        push_watch_event(&psxRegs, PSX_WATCH_DMA, 4,
                         0x80000000u | hit, value, psxRegs.GPR.n.a0);
    }
}

void psx_trace_on_frame(void)
{
    psx_trace_frame++;
}

void psx_trace_exec(psxRegisters *regs, uint32_t pc, uint32_t code)
{
    uint32_t phys;

    psx_current_pc = canonical_va(pc);
    psx_current_code = code;

    if (!psx_trace_flags)
        return;
    if ((psx_trace_flags & PSX_TRACE_CDL_EXEC) && ram_phys(pc, &phys))
        psx_cdl[phys & ~3u] |= PSX_CDL_EXEC;
    if (psx_trace_flags & PSX_TRACE_WATCH) {
        uint32_t a0 = regs ? regs->GPR.n.a0 : 0;
        uint32_t a1 = regs ? regs->GPR.n.a1 : 0;
        match_watches(regs, PSX_WATCH_EXEC, 4, psx_current_pc, a0, a1);
    }
}

static void add_indirect_edge(uint32_t from_pc, uint32_t to_pc, int is_call)
{
    uint32_t from = kseg0_va(from_pc) & ~3u;
    uint32_t to = kseg0_va(to_pc) & ~3u;
    uint32_t kind_bit = is_call ? 0x80000000u : 0u;
    uint32_t slot = ((from * 2654435761u) ^ (to * 2246822519u)) &
                    (PSX_INDIRECT_EDGE_CAP - 1);
    uint32_t probes;

    for (probes = 0; probes < PSX_INDIRECT_EDGE_CAP; probes++) {
        PsxIndirectEdge *edge = &psx_edges[slot];
        if (edge->from_pc == 0) {
            edge->from_pc = from;
            edge->to_pc = to;
            edge->count = 1u | kind_bit;
            return;
        }
        if (edge->from_pc == from && edge->to_pc == to &&
            (edge->count & 0x80000000u) == kind_bit) {
            uint32_t count = edge->count & 0x7fffffffu;
            if (count != 0x7fffffffu)
                count++;
            edge->count = count | kind_bit;
            return;
        }
        slot = (slot + 1) & (PSX_INDIRECT_EDGE_CAP - 1);
    }
}

void psx_trace_branch(psxRegisters *regs, uint32_t target_pc, int taken)
{
    uint32_t code = psx_current_code;
    uint32_t pc = psx_current_pc;
    uint32_t op = code >> 26;
    uint32_t funct = code & 0x3fu;
    uint32_t rs = (code >> 21) & 0x1fu;
    uint32_t rt = (code >> 16) & 0x1fu;
    int conditional = (op == 1u) || (op >= 4u && op <= 7u);

    (void)regs;

    if (!psx_trace_flags)
        return;

    if (psx_trace_flags & PSX_TRACE_CDL_EXEC) {
        if (conditional) {
            uint32_t phys;
            if (ram_phys(pc, &phys))
                psx_cdl[phys & ~3u] |= taken ? PSX_CDL_BR_TAKEN
                                             : PSX_CDL_BR_FALL;
        }
        if (taken && op == 3u) {
            mark_entry(target_pc);
        } else if (taken && op == 1u && (rt == 0x10u || rt == 0x11u)) {
            mark_entry(target_pc);
        } else if (op == 0u && funct == 9u) {
            mark_entry(target_pc);
        }
    }

    if (psx_trace_flags & PSX_TRACE_EDGES) {
        if (op == 0u && funct == 9u) {
            add_indirect_edge(pc, target_pc, 1);
        } else if (op == 0u && funct == 8u && rs != 31u) {
            add_indirect_edge(pc, target_pc, 0);
        }
    }
}

static int mark_overwritten_words(uint32_t phys, uint32_t width)
{
    uint32_t first;
    uint32_t last_byte;
    uint32_t last;
    uint32_t word;
    int changed = 0;

    if (width == 0)
        return 0;
    first = phys & ~3u;
    last_byte = phys + width - 1u;
    if (last_byte >= PSX_CDL_SIZE)
        last_byte = PSX_CDL_SIZE - 1u;
    last = last_byte & ~3u;
    for (word = first;; word += 4u) {
        if (psx_cdl[word] & PSX_CDL_EXEC) {
            psx_cdl[word] = (uint8_t)((psx_cdl[word] & ~0x0fu) |
                                      PSX_CDL_OVERWRITTEN);
            changed = 1;
        }
        if (word >= last)
            break;
    }
    return changed;
}

void psx_trace_mem_read(psxRegisters *regs, uint32_t addr, uint32_t width,
                        uint32_t value)
{
    uint32_t phys;
    uint32_t i;

    if (!psx_trace_flags)
        return;
    if (!ram_phys(addr, &phys))
        return;

    if (psx_trace_flags & PSX_TRACE_CDL_DATA) {
        for (i = 0; i < width; i++)
            psx_cdl[(phys + i) & 0x1fffffu] |= PSX_CDL_READ;
    }
    if (psx_trace_flags & PSX_TRACE_WATCH) {
        uint32_t a0 = regs ? regs->GPR.n.a0 : 0;
        match_watches(regs, PSX_WATCH_READ, width, addr, value, a0);
    }
}

void psx_trace_mem_write(psxRegisters *regs, uint32_t addr, uint32_t width,
                         uint32_t value)
{
    uint32_t phys;
    uint32_t i;

    if (!psx_trace_flags)
        return;
    if (!ram_phys(addr, &phys))
        return;
    if (width == 1)
        value &= 0xffu;
    else if (width == 2)
        value &= 0xffffu;

    if (mark_overwritten_words(phys, width))
        psx_overlay_epoch++;
    if (psx_trace_flags & PSX_TRACE_CDL_DATA) {
        for (i = 0; i < width; i++)
            psx_cdl[(phys + i) & 0x1fffffu] |= PSX_CDL_WRITE;
    }
    if (psx_trace_flags & PSX_TRACE_WATCH) {
        uint32_t a0 = regs ? regs->GPR.n.a0 : 0;
        match_watches(regs, PSX_WATCH_WRITE, width, addr, value, a0);
    }
}

void psx_trace_dma_write(uint32_t addr, uint32_t size)
{
    uint32_t phys;
    uint32_t i;

    if (!psx_trace_flags || size == 0)
        return;
    if (!ram_phys(addr, &phys))
        return;
    if (size > PSX_CDL_SIZE - phys)
        size = PSX_CDL_SIZE - phys;

    if (mark_overwritten_words(phys, size))
        psx_overlay_epoch++;
    if (psx_trace_flags & PSX_TRACE_CDL_DATA) {
        for (i = 0; i < size; i++)
            psx_cdl[(phys + i) & 0x1fffffu] |= PSX_CDL_DMA;
    }
    if (psx_trace_flags & PSX_TRACE_WATCH)
        match_dma_watches(phys, size);
}

EMSCRIPTEN_KEEPALIVE
uint8_t *get_active_cdl_ptr(void)
{
    return psx_cdl;
}

EMSCRIPTEN_KEEPALIVE
int get_active_cdl_size(void)
{
    return (int)sizeof(psx_cdl);
}

EMSCRIPTEN_KEEPALIVE
void psx_trace_set_flags(uint32_t flags)
{
    psx_trace_flags = flags;
}

EMSCRIPTEN_KEEPALIVE
uint32_t psx_trace_get_flags(void)
{
    return psx_trace_flags;
}

EMSCRIPTEN_KEEPALIVE
void psx_trace_reset(void)
{
    memset(psx_cdl, 0, sizeof(psx_cdl));
    memset(psx_edges, 0, sizeof(psx_edges));
    memset(psx_events, 0, sizeof(psx_events));
    memset(&psx_regs_snapshot, 0, sizeof(psx_regs_snapshot));
    psx_events_total = 0;
    psx_trace_frame = 0;
    psx_overlay_epoch = 0;
    psx_current_pc = 0;
    psx_current_code = 0;
}

EMSCRIPTEN_KEEPALIVE
uint32_t psx_trace_get_frame(void)
{
    return psx_trace_frame;
}

EMSCRIPTEN_KEEPALIVE
uint32_t psx_trace_get_overlay_epoch(void)
{
    return psx_overlay_epoch;
}

EMSCRIPTEN_KEEPALIVE
const void *psx_trace_get_regs_snapshot(void)
{
    uint32_t i;

    psx_regs_snapshot.pc = psxRegs.pc;
    psx_regs_snapshot.hi = psxRegs.GPR.n.hi;
    psx_regs_snapshot.lo = psxRegs.GPR.n.lo;
    for (i = 0; i < 32; i++)
        psx_regs_snapshot.gpr[i] = psxRegs.GPR.r[i];
    return &psx_regs_snapshot;
}

EMSCRIPTEN_KEEPALIVE
const PsxIndirectEdge *psx_trace_get_edges_ptr(void)
{
    return psx_edges;
}

EMSCRIPTEN_KEEPALIVE
int psx_trace_get_edges_cap(void)
{
    return (int)PSX_INDIRECT_EDGE_CAP;
}

EMSCRIPTEN_KEEPALIVE
int psx_trace_set_watch(int slot, uint32_t va_start, uint32_t va_end,
                        uint32_t kind_mask)
{
    uint32_t lo;
    uint32_t hi;

    if (slot < 0 || slot >= (int)PSX_WATCHPOINT_CAP)
        return 0;
    if (!ram_phys(va_start, &lo) || !ram_phys(va_end, &hi) || hi < lo)
        return 0;

    kind_mask &= PSX_WATCH_EXEC | PSX_WATCH_READ | PSX_WATCH_WRITE |
                 PSX_WATCH_DMA;
    psx_watches[slot].active = kind_mask != 0;
    psx_watches[slot].lo = lo;
    psx_watches[slot].hi = hi;
    psx_watches[slot].kind_mask = kind_mask;
    return 1;
}

EMSCRIPTEN_KEEPALIVE
void psx_trace_clear_watches(void)
{
    memset(psx_watches, 0, sizeof(psx_watches));
}

EMSCRIPTEN_KEEPALIVE
const PsxWatchEvent *psx_trace_get_events_ptr(void)
{
    return psx_events;
}

EMSCRIPTEN_KEEPALIVE
uint32_t psx_trace_get_events_write_idx(void)
{
    return psx_events_total;
}
