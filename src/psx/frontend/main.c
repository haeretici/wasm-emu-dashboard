/*
 * Browser host for PCSX ReARMed.
 *
 * The core boots from the embedded OpenBIOS image at /bios/openbios.bin.
 * HLE is refused: a disc that did not load that file does not start.
 */
#include <emscripten/emscripten.h>

#include <stdarg.h>
#include <stdbool.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>

#include "libretro.h"
#include "psxcommon.h"
#include "sio.h"
#include "trace.h"

#define FB_MAX_W 1024
#define FB_MAX_H 512
/* One ScriptProcessor period at 1000%, or the 16-frame unlimited cap at a
 * 240 Hz display, has to fit between pulls. A short ring drops samples and clicks. */
#define AUDIO_RING 262144
#define AUDIO_PULL 2048

static enum retro_pixel_format pixfmt = RETRO_PIXEL_FORMAT_RGB565;
static uint8_t *rgba;
static unsigned fb_w = 320;
static unsigned fb_h = 240;

static int16_t audio_ring[AUDIO_RING * 2];
static unsigned audio_r;
static unsigned audio_w;
static unsigned audio_count;
static float audio_out[AUDIO_PULL * 2];

static uint32_t pad_bits[2];
static int core_ready;
static int game_loaded;

static uint8_t *state_buf;
static size_t state_cap;

static const char *bios_label = "none";

void run_frame(void);

/* Values the software core can honor that match DuckStation's defaults.
 * The host used to leave these unset, and the core then keeps the zero
 * init: reverb off, interpolation off, 16-bit output, interlace forced off.
 * True color, PGXP, and internal resolution above 1x are not in this GPU. */
static const char *duckstation_option(const char *key)
{
    if (!strcmp(key, "pcsx_rearmed_spu_reverb"))
        return "enabled";
    if (!strcmp(key, "pcsx_rearmed_spu_interpolation"))
        return "gaussian";
    if (!strcmp(key, "pcsx_rearmed_dithering"))
        return "disabled";
    if (!strcmp(key, "pcsx_rearmed_rgb32_output"))
        return "enabled";
    if (!strcmp(key, "pcsx_rearmed_show_overscan"))
        return "disabled";
    if (!strcmp(key, "pcsx_rearmed_screen_centering"))
        return "auto";
    if (!strcmp(key, "pcsx_rearmed_neon_interlace_enable_v2"))
        return "auto";
    if (!strcmp(key, "pcsx_rearmed_noxadecoding"))
        return "enabled";
    if (!strcmp(key, "pcsx_rearmed_nocdaudio"))
        return "enabled";
    if (!strcmp(key, "pcsx_rearmed_frameskip_type"))
        return "disabled";
    if (!strcmp(key, "pcsx_rearmed_gpu_slow_llists"))
        return "auto";
    if (!strcmp(key, "pcsx_rearmed_neon_enhancement_enable"))
        return "disabled";
    if (!strcmp(key, "pcsx_rearmed_scale_hires"))
        return "disabled";
    return NULL;
}

static void ensure_dir(const char *path)
{
    mkdir(path, 0775);
}

static void ensure_rgba(unsigned width, unsigned height)
{
    size_t bytes = (size_t)width * height * 4;
    if (rgba && fb_w == width && fb_h == height)
        return;
    free(rgba);
    rgba = (uint8_t *)calloc(1, bytes);
    fb_w = width;
    fb_h = height;
}

static void push_audio_frame(int16_t left, int16_t right)
{
    if (audio_count == AUDIO_RING) {
        audio_r = (audio_r + 1) % AUDIO_RING;
        audio_count--;
    }
    audio_ring[audio_w * 2] = left;
    audio_ring[audio_w * 2 + 1] = right;
    audio_w = (audio_w + 1) % AUDIO_RING;
    audio_count++;
}

static void on_video(const void *data, unsigned width, unsigned height, size_t pitch)
{
    unsigned x, y;

    if (!data || width == 0 || height == 0)
        return;
    if (width > FB_MAX_W)
        width = FB_MAX_W;
    if (height > FB_MAX_H)
        height = FB_MAX_H;

    ensure_rgba(width, height);
    if (!rgba)
        return;

    for (y = 0; y < height; y++) {
        const uint8_t *row = (const uint8_t *)data + y * pitch;
        uint8_t *dst = rgba + (size_t)y * width * 4;

        if (pixfmt == RETRO_PIXEL_FORMAT_XRGB8888) {
            for (x = 0; x < width; x++) {
                dst[x * 4 + 0] = row[x * 4 + 2];
                dst[x * 4 + 1] = row[x * 4 + 1];
                dst[x * 4 + 2] = row[x * 4 + 0];
                dst[x * 4 + 3] = 255;
            }
        } else {
            const uint16_t *pix = (const uint16_t *)row;
            for (x = 0; x < width; x++) {
                uint16_t c = pix[x];
                dst[x * 4 + 0] = (uint8_t)(((c >> 11) & 31) << 3);
                dst[x * 4 + 1] = (uint8_t)(((c >> 5) & 63) << 2);
                dst[x * 4 + 2] = (uint8_t)((c & 31) << 3);
                dst[x * 4 + 3] = 255;
            }
        }
    }
}

static void on_audio_sample(int16_t left, int16_t right)
{
    push_audio_frame(left, right);
}

static size_t on_audio(const int16_t *data, size_t frames)
{
    size_t i;
    for (i = 0; i < frames; i++)
        push_audio_frame(data[i * 2], data[i * 2 + 1]);
    return frames;
}

static void on_poll(void)
{
}

static int16_t on_input(unsigned port, unsigned device, unsigned index, unsigned id)
{
    (void)index;
    if (port > 1 || device != RETRO_DEVICE_JOYPAD || id > 31)
        return 0;
    return (int16_t)((pad_bits[port] >> id) & 1u);
}

static void core_log(enum retro_log_level level, const char *fmt, ...)
{
    va_list ap;
    (void)level;
    fprintf(stderr, "pcsx: ");
    va_start(ap, fmt);
    vfprintf(stderr, fmt, ap);
    va_end(ap);
}

static bool env_cb(unsigned cmd, void *data)
{
    switch (cmd) {
    case RETRO_ENVIRONMENT_GET_SYSTEM_DIRECTORY:
        ensure_dir("/bios");
        *(const char **)data = "/bios";
        return true;
    case RETRO_ENVIRONMENT_GET_SAVE_DIRECTORY:
        ensure_dir("/saves");
        *(const char **)data = "/saves";
        return true;
    case RETRO_ENVIRONMENT_GET_CAN_DUPE:
        *(bool *)data = true;
        return true;
    case RETRO_ENVIRONMENT_SET_PIXEL_FORMAT: {
        enum retro_pixel_format fmt = *(enum retro_pixel_format *)data;
        if (fmt != RETRO_PIXEL_FORMAT_RGB565 && fmt != RETRO_PIXEL_FORMAT_XRGB8888)
            return false;
        pixfmt = fmt;
        return true;
    }
    case RETRO_ENVIRONMENT_GET_VARIABLE: {
        struct retro_variable *var = data;
        if (!var || !var->key)
            return false;
        /* Force the bundled image. "auto" would still fall back to HLE. */
        if (!strcmp(var->key, "pcsx_rearmed_bios")) {
            var->value = "openbios.bin";
            return true;
        }
        /* Slot 1 stays in Mcd1Data (libretro). An empty path makes LoadMcd
         * keep the formatted image and makes SaveMcd a no-op, so the page
         * has to copy that RAM to IndexedDB. Slot 2 stays disabled until
         * the page inserts a card with format_memcard or load_memcard.
         */
        if (!strcmp(var->key, "pcsx_rearmed_memcard1")) {
            var->value = "libretro";
            return true;
        }
        if (!strcmp(var->key, "pcsx_rearmed_memcard2")) {
            var->value = "none";
            return true;
        }
        if (!strcmp(var->key, "pcsx_rearmed_region")) {
            var->value = "auto";
            return true;
        }
        if (!strcmp(var->key, "pcsx_rearmed_show_bios_bootlogo")) {
            var->value = "disabled";
            return true;
        }
        {
            const char *value = duckstation_option(var->key);
            if (value) {
                var->value = value;
                return true;
            }
        }
        return false;
    }
    case RETRO_ENVIRONMENT_GET_VARIABLE_UPDATE:
        *(bool *)data = false;
        return true;
    case RETRO_ENVIRONMENT_GET_LOG_INTERFACE: {
        struct retro_log_callback *log = data;
        log->log = core_log;
        return true;
    }
    case RETRO_ENVIRONMENT_GET_CORE_OPTIONS_VERSION:
        *(unsigned *)data = 2;
        return true;
    case RETRO_ENVIRONMENT_GET_MESSAGE_INTERFACE_VERSION:
        *(unsigned *)data = 1;
        return true;
    case RETRO_ENVIRONMENT_SET_VARIABLES:
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_V2:
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_V2_INTL:
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_UPDATE_DISPLAY_CALLBACK:
    case RETRO_ENVIRONMENT_SET_CORE_OPTIONS_DISPLAY:
    case RETRO_ENVIRONMENT_SET_CONTROLLER_INFO:
    case RETRO_ENVIRONMENT_SET_INPUT_DESCRIPTORS:
    case RETRO_ENVIRONMENT_SET_PERFORMANCE_LEVEL:
    case RETRO_ENVIRONMENT_SET_GEOMETRY:
    case RETRO_ENVIRONMENT_SET_SYSTEM_AV_INFO:
    case RETRO_ENVIRONMENT_SET_MESSAGE:
    case RETRO_ENVIRONMENT_SET_MESSAGE_EXT:
    case RETRO_ENVIRONMENT_SET_MEMORY_MAPS:
    case RETRO_ENVIRONMENT_SET_DISK_CONTROL_INTERFACE:
    case RETRO_ENVIRONMENT_SET_DISK_CONTROL_EXT_INTERFACE:
    case RETRO_ENVIRONMENT_SET_MINIMUM_AUDIO_LATENCY:
    case RETRO_ENVIRONMENT_SET_SERIALIZATION_QUIRKS:
    case RETRO_ENVIRONMENT_SET_SUPPORT_ACHIEVEMENTS:
        return true;
    default:
        return false;
    }
}

static void boot_core(void)
{
    if (core_ready)
        return;
    ensure_dir("/bios");
    ensure_dir("/saves");
    ensure_dir("/disc");
    ensure_rgba(fb_w, fb_h);
    retro_set_environment(env_cb);
    retro_set_video_refresh(on_video);
    retro_set_audio_sample(on_audio_sample);
    retro_set_audio_sample_batch(on_audio);
    retro_set_input_poll(on_poll);
    retro_set_input_state(on_input);
    retro_init();
    core_ready = 1;
}

EMSCRIPTEN_KEEPALIVE
int load_disc(const char *path)
{
    struct retro_game_info info;

    if (!path || !path[0])
        return 0;

    boot_core();

    if (game_loaded) {
        emscripten_cancel_main_loop();
        retro_unload_game();
        game_loaded = 0;
    }

    memset(&info, 0, sizeof(info));
    info.path = path;
    bios_label = "none";

    if (!retro_load_game(&info)) {
        fprintf(stderr, "pcsx_rearmed: retro_load_game failed for %s\n", path);
        return 0;
    }
    if (Config.HLE) {
        fprintf(stderr, "pcsx_rearmed: OpenBIOS was not loaded; refusing HLE\n");
        bios_label = "HLE";
        return 0;
    }

    bios_label = "OpenBIOS";
    game_loaded = 1;
    fprintf(stderr, "pcsx_rearmed: using OpenBIOS (%s)\n", Config.Bios[0]);
    emscripten_cancel_main_loop();
    emscripten_set_main_loop(run_frame, 0, 0);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
int init_emulator(uint8_t *rom_data, size_t rom_size, int sample_rate)
{
    FILE *f;
    (void)sample_rate;
    ensure_dir("/disc");
    f = fopen("/disc/game.bin", "wb");
    if (!f)
        return 0;
    if (rom_data && rom_size)
        fwrite(rom_data, 1, rom_size, f);
    fclose(f);
    return load_disc("/disc/game.bin");
}

EMSCRIPTEN_KEEPALIVE
void run_frame(void)
{
    if (!game_loaded)
        return;
    psx_trace_on_frame();
    retro_run();
}

EMSCRIPTEN_KEEPALIVE
void pause_emulator(void)
{
    emscripten_cancel_main_loop();
}

EMSCRIPTEN_KEEPALIVE
void resume_emulator(void)
{
    if (!game_loaded)
        return;
    emscripten_cancel_main_loop();
    emscripten_set_main_loop(run_frame, 0, 0);
}

EMSCRIPTEN_KEEPALIVE
void reset_emulator(void)
{
    if (game_loaded)
        retro_reset();
}

EMSCRIPTEN_KEEPALIVE
uint8_t *get_screen_buffer_ptr(void)
{
    if (!rgba)
        ensure_rgba(fb_w, fb_h);
    return rgba;
}

EMSCRIPTEN_KEEPALIVE
int get_screen_width(void)
{
    return (int)fb_w;
}

EMSCRIPTEN_KEEPALIVE
int get_screen_height(void)
{
    return (int)fb_h;
}

EMSCRIPTEN_KEEPALIVE
uint8_t *get_system_ram_ptr(void)
{
    if (!core_ready)
        return NULL;
    return retro_get_memory_data(RETRO_MEMORY_SYSTEM_RAM);
}

EMSCRIPTEN_KEEPALIVE
int get_system_ram_size(void)
{
    return (int)retro_get_memory_size(RETRO_MEMORY_SYSTEM_RAM);
}

EMSCRIPTEN_KEEPALIVE
const char *get_bios_label(void)
{
    return bios_label;
}

EMSCRIPTEN_KEEPALIVE
float *fill_audio_buffer(int frames)
{
    int i;
    if (frames < 0)
        frames = 0;
    if (frames > AUDIO_PULL)
        frames = AUDIO_PULL;
    for (i = 0; i < frames; i++) {
        float left = 0.f;
        float right = 0.f;
        if (audio_count) {
            left = audio_ring[audio_r * 2] / 32768.f;
            right = audio_ring[audio_r * 2 + 1] / 32768.f;
            audio_r = (audio_r + 1) % AUDIO_RING;
            audio_count--;
        }
        audio_out[i] = left;
        audio_out[AUDIO_PULL + i] = right;
    }
    return audio_out;
}

EMSCRIPTEN_KEEPALIVE
int get_audio_queued(void)
{
    return (int)audio_count;
}

EMSCRIPTEN_KEEPALIVE
void clear_audio_queue(void)
{
    audio_r = 0;
    audio_w = 0;
    audio_count = 0;
}

EMSCRIPTEN_KEEPALIVE
unsigned int get_save_state_size(void)
{
    if (!game_loaded)
        return 0;
    return (unsigned int)retro_serialize_size();
}

EMSCRIPTEN_KEEPALIVE
unsigned char *save_state(void)
{
    size_t n;
    if (!game_loaded)
        return NULL;
    n = retro_serialize_size();
    if (n == 0)
        return NULL;
    if (state_cap < n) {
        free(state_buf);
        state_buf = (uint8_t *)malloc(n);
        state_cap = state_buf ? n : 0;
    }
    if (!state_buf || !retro_serialize(state_buf, n))
        return NULL;
    return state_buf;
}

EMSCRIPTEN_KEEPALIVE
bool load_state(const unsigned char *data, unsigned int size)
{
    if (!game_loaded || !data || size == 0)
        return false;
    return retro_unserialize(data, size);
}

EMSCRIPTEN_KEEPALIVE
void set_controller_state(int player, uint32_t button_mask, int is_pressed)
{
    if (player < 0 || player > 1)
        return;
    if (is_pressed)
        pad_bits[player] |= button_mask;
    else
        pad_bits[player] &= ~button_mask;
}

static unsigned char *memcard_bytes(int slot)
{
    if (slot == 1)
        return (unsigned char *)Mcd1Data;
    if (slot == 2)
        return (unsigned char *)Mcd2Data;
    return NULL;
}

/* Same directory layout as libretro init_memcard. A card created here is
 * the kind of blank image slot 1 already gets on boot.
 */
static void format_memcard_bytes(unsigned char *mcd)
{
    unsigned off = 0;
    unsigned i;

    memset(mcd, 0, MCD_SIZE);
    mcd[off++] = 'M';
    mcd[off++] = 'C';
    off += 0x7d;
    mcd[off++] = 0x0e;

    for (i = 0; i < 15; i++) {
        mcd[off++] = 0xa0;
        off += 0x07;
        mcd[off++] = 0xff;
        mcd[off++] = 0xff;
        off += 0x75;
        mcd[off++] = 0xa0;
    }

    for (i = 0; i < 20; i++) {
        mcd[off++] = 0xff;
        mcd[off++] = 0xff;
        mcd[off++] = 0xff;
        mcd[off++] = 0xff;
        off += 0x04;
        mcd[off++] = 0xff;
        mcd[off++] = 0xff;
        off += 0x76;
    }
}

static void mark_memcard_inserted(int slot)
{
    McdDisable[slot - 1] = 0;
    McdFlag[slot - 1] |= 8;
}

EMSCRIPTEN_KEEPALIVE
int get_memcard_size(void)
{
    return MCD_SIZE;
}

EMSCRIPTEN_KEEPALIVE
unsigned char *get_memcard_ptr(int slot)
{
    return memcard_bytes(slot);
}

EMSCRIPTEN_KEEPALIVE
int memcard_is_enabled(int slot)
{
    if (slot < 1 || slot > 2)
        return 0;
    return McdDisable[slot - 1] ? 0 : 1;
}

EMSCRIPTEN_KEEPALIVE
int format_memcard(int slot)
{
    unsigned char *data = memcard_bytes(slot);
    if (!data)
        return 0;
    format_memcard_bytes(data);
    mark_memcard_inserted(slot);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
int disable_memcard(int slot)
{
    /* Slot 1 is the card every game gets. Only slot 2 can be removed. */
    if (slot != 2)
        return 0;
    McdDisable[1] = 1;
    return 1;
}

EMSCRIPTEN_KEEPALIVE
int load_memcard(int slot, const unsigned char *data, int size)
{
    unsigned char *dst = memcard_bytes(slot);
    if (!dst || !data || size != MCD_SIZE)
        return 0;
    memcpy(dst, data, MCD_SIZE);
    mark_memcard_inserted(slot);
    return 1;
}

EMSCRIPTEN_KEEPALIVE
unsigned char *my_malloc(unsigned int length)
{
    return (unsigned char *)calloc(length ? length : 1, 1);
}

EMSCRIPTEN_KEEPALIVE
void my_free(unsigned char *ptr)
{
    free(ptr);
}
