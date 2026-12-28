/*
 * tinta-helper.c - Lightweight Linux input helper for Tinta
 *
 * Subcommands:
 *   probe
 *       Prints JSON diagnostics about /dev/uinput and readable keyboard evdev nodes.
 *
 *   uinput-daemon
 *       Creates a persistent virtual keyboard ("Tinta Virtual Keyboard") and accepts
 *       commands on stdin (one per line):
 *         PING
 *         PASTE_CTRL_V
 *         PASTE_CTRL_SHIFT_V
 *         PASTE_SHIFT_INSERT
 *         COPY_CTRL_C
 *         ENTER
 *         ESCAPE
 *         BACKSPACE
 *         QUIT
 *       Writes JSON lines to stdout: {"ev":"ready"} / {"ev":"ok","cmd":"..."} / {"ev":"err",...}
 *
 *   key <spec>
 *       One-shot key injection (fallback). <spec>: ctrl+v, ctrl+shift+v, shift+insert, ctrl+c, enter, escape, backspace.
 *
 *   watch --keys <code1,code2,...> [--hands-free 0|1]
 *       Monitors all readable keyboard /dev/input/event* devices (ignoring Tinta's own virtual keyboard)
 *       using poll() and emits JSON events:
 *         {"ev":"ready","devices":N,"paths":[...]}
 *         {"ev":"down","ts":ms,"locked":false}
 *         {"ev":"up","ts":ms,"held_ms":M,"tap":true|false}
 *         {"ev":"locked","ts":ms}
 *         {"ev":"unlock_stop","ts":ms}
 *         {"ev":"cancel","ts":ms}
 *         {"ev":"warn","msg":"..."}
 *       Supports generic modifier groups: passing negative pseudo-codes
 *         -1 = any Ctrl (LEFTCTRL or RIGHTCTRL)
 *         -2 = any Alt  (LEFTALT or RIGHTALT)
 *         -3 = any Shift (LEFTSHIFT or RIGHTSHIFT)
 *         -4 = any Meta/Super (LEFTMETA or RIGHTMETA)
 *
 * Compile: gcc -O2 -Wall -Wextra -o tinta-helper tinta-helper.c
 */

#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/input.h>
#include <linux/uinput.h>
#include <poll.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <time.h>
#include <unistd.h>

#define MAX_DEVS 64
#define MAX_KEYS 8
#define VIRTUAL_NAME "Tinta Virtual Keyboard"
#define VIRTUAL_VENDOR 0x1209
#define VIRTUAL_PRODUCT 0x5449

static volatile sig_atomic_t g_running = 1;

static void handle_sig(int sig) {
    (void)sig;
    g_running = 0;
}

static void install_sig_handlers(void) {
    struct sigaction sa;
    memset(&sa, 0, sizeof(sa));
    sa.sa_handler = handle_sig;
    sigemptyset(&sa.sa_mask);
    /* No SA_RESTART so SIGTERM/SIGINT interrupt poll() and fgets() immediately. */
    sa.sa_flags = 0;
    sigaction(SIGTERM, &sa, NULL);
    sigaction(SIGINT, &sa, NULL);
    signal(SIGPIPE, SIG_IGN);
}

static uint64_t now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000ULL + (uint64_t)(ts.tv_nsec / 1000000ULL);
}

static void json_escape_print(const char *s) {
    putchar('"');
    for (; s && *s; s++) {
        unsigned char c = (unsigned char)*s;
        if (c == '"' || c == '\\') {
            putchar('\\');
            putchar((char)c);
        } else if (c == '\n') {
            fputs("\\n", stdout);
        } else if (c == '\r') {
            fputs("\\r", stdout);
        } else if (c == '\t') {
            fputs("\\t", stdout);
        } else if (c < 0x20) {
            printf("\\u%04x", c);
        } else {
            putchar((char)c);
        }
    }
    putchar('"');
}

static bool test_bit(const unsigned long *bits, size_t bit) {
    return (bits[bit / (8 * sizeof(unsigned long))] >> (bit % (8 * sizeof(unsigned long)))) & 1UL;
}

static bool is_keyboard_fd(int fd, char *name_out, size_t name_sz) {
    unsigned long ev_bits[(EV_MAX + 1) / (8 * sizeof(unsigned long)) + 1];
    unsigned long key_bits[(KEY_MAX + 1) / (8 * sizeof(unsigned long)) + 1];
    memset(ev_bits, 0, sizeof(ev_bits));
    memset(key_bits, 0, sizeof(key_bits));

    if (name_out && name_sz > 0) {
        name_out[0] = '\0';
        if (ioctl(fd, EVIOCGNAME(name_sz), name_out) < 0) {
            name_out[0] = '\0';
        }
    }

    /* Never monitor our own virtual keyboard */
    struct input_id id;
    if (ioctl(fd, EVIOCGID, &id) >= 0) {
        if (id.vendor == VIRTUAL_VENDOR && id.product == VIRTUAL_PRODUCT) {
            return false;
        }
    }
    if (name_out && strstr(name_out, VIRTUAL_NAME) != NULL) {
        return false;
    }

    if (ioctl(fd, EVIOCGBIT(0, sizeof(ev_bits)), ev_bits) < 0) return false;
    if (!test_bit(ev_bits, EV_KEY)) return false;
    if (ioctl(fd, EVIOCGBIT(EV_KEY, sizeof(key_bits)), key_bits) < 0) return false;

    /* Must have typical keyboard keys (A, Enter, Space, or LeftCtrl) to skip mice/power buttons */
    int score = 0;
    if (test_bit(key_bits, KEY_A)) score++;
    if (test_bit(key_bits, KEY_Z)) score++;
    if (test_bit(key_bits, KEY_SPACE)) score++;
    if (test_bit(key_bits, KEY_ENTER)) score++;
    if (test_bit(key_bits, KEY_LEFTCTRL)) score++;
    if (test_bit(key_bits, KEY_ESC)) score++;
    return score >= 4;
}

static bool match_code(int actual, int target) {
    if (target == -1) return actual == KEY_LEFTCTRL || actual == KEY_RIGHTCTRL;
    if (target == -2) return actual == KEY_LEFTALT || actual == KEY_RIGHTALT;
    if (target == -3) return actual == KEY_LEFTSHIFT || actual == KEY_RIGHTSHIFT;
    if (target == -4) return actual == KEY_LEFTMETA || actual == KEY_RIGHTMETA;
    return actual == target;
}

static int uinput_create(void) {
    int fd = open("/dev/uinput", O_WRONLY | O_NONBLOCK);
    if (fd < 0) return -1;

    if (ioctl(fd, UI_SET_EVBIT, EV_KEY) < 0 || ioctl(fd, UI_SET_EVBIT, EV_SYN) < 0) {
        close(fd);
        return -1;
    }

    static const int emit_keys[] = {
        KEY_LEFTCTRL, KEY_LEFTSHIFT, KEY_LEFTALT,
        KEY_V, KEY_C, KEY_INSERT, KEY_ENTER, KEY_ESC, KEY_BACKSPACE
    };
    for (size_t i = 0; i < sizeof(emit_keys) / sizeof(emit_keys[0]); i++) {
        if (ioctl(fd, UI_SET_KEYBIT, emit_keys[i]) < 0) {
            close(fd);
            return -1;
        }
    }

    struct uinput_setup us;
    memset(&us, 0, sizeof(us));
    us.id.bustype = BUS_USB;
    us.id.vendor = VIRTUAL_VENDOR;
    us.id.product = VIRTUAL_PRODUCT;
    us.id.version = 1;
    snprintf(us.name, UINPUT_MAX_NAME_SIZE, "%s", VIRTUAL_NAME);

    if (ioctl(fd, UI_DEV_SETUP, &us) < 0 || ioctl(fd, UI_DEV_CREATE) < 0) {
        close(fd);
        return -1;
    }
    /* Give compositor/libinput a moment to register the virtual keyboard */
    usleep(180000);
    return fd;
}

static int emit_ev(int fd, uint16_t type, uint16_t code, int32_t value) {
    struct input_event ie;
    memset(&ie, 0, sizeof(ie));
    ie.type = type;
    ie.code = code;
    ie.value = value;
    ssize_t wr = write(fd, &ie, sizeof(ie));
    return wr == (ssize_t)sizeof(ie) ? 0 : -1;
}

static int emit_syn(int fd) {
    return emit_ev(fd, EV_SYN, SYN_REPORT, 0);
}

static int send_chord(int fd, const int *mods, size_t nmods, int key) {
    for (size_t i = 0; i < nmods; i++) {
        if (emit_ev(fd, EV_KEY, (uint16_t)mods[i], 1) < 0) return -1;
        if (emit_syn(fd) < 0) return -1;
        usleep(12000);
    }
    if (emit_ev(fd, EV_KEY, (uint16_t)key, 1) < 0) return -1;
    if (emit_syn(fd) < 0) return -1;
    usleep(22000);
    if (emit_ev(fd, EV_KEY, (uint16_t)key, 0) < 0) return -1;
    if (emit_syn(fd) < 0) return -1;
    usleep(12000);
    for (size_t i = nmods; i > 0; i--) {
        if (emit_ev(fd, EV_KEY, (uint16_t)mods[i - 1], 0) < 0) return -1;
        if (emit_syn(fd) < 0) return -1;
        usleep(10000);
    }
    return 0;
}

static int run_key_cmd(int fd, const char *cmd) {
    if (strcmp(cmd, "PASTE_CTRL_V") == 0 || strcmp(cmd, "ctrl+v") == 0) {
        int m[] = { KEY_LEFTCTRL };
        return send_chord(fd, m, 1, KEY_V);
    } else if (strcmp(cmd, "PASTE_CTRL_SHIFT_V") == 0 || strcmp(cmd, "ctrl+shift+v") == 0) {
        int m[] = { KEY_LEFTCTRL, KEY_LEFTSHIFT };
        return send_chord(fd, m, 2, KEY_V);
    } else if (strcmp(cmd, "PASTE_SHIFT_INSERT") == 0 || strcmp(cmd, "shift+insert") == 0) {
        int m[] = { KEY_LEFTSHIFT };
        return send_chord(fd, m, 1, KEY_INSERT);
    } else if (strcmp(cmd, "COPY_CTRL_C") == 0 || strcmp(cmd, "ctrl+c") == 0) {
        int m[] = { KEY_LEFTCTRL };
        return send_chord(fd, m, 1, KEY_C);
    } else if (strcmp(cmd, "ENTER") == 0 || strcmp(cmd, "enter") == 0) {
        return send_chord(fd, NULL, 0, KEY_ENTER);
    } else if (strcmp(cmd, "ESCAPE") == 0 || strcmp(cmd, "escape") == 0) {
        return send_chord(fd, NULL, 0, KEY_ESC);
    } else if (strcmp(cmd, "BACKSPACE") == 0 || strcmp(cmd, "backspace") == 0) {
        return send_chord(fd, NULL, 0, KEY_BACKSPACE);
    }
    errno = EINVAL;
    return -1;
}

static int cmd_probe(void) {
    bool uinput_exists = (access("/dev/uinput", F_OK) == 0);
    bool uinput_rw = (access("/dev/uinput", R_OK | W_OK) == 0);
    int uinput_err = uinput_rw ? 0 : errno;

    int total_ev = 0;
    int readable_ev = 0;
    int kb_count = 0;

    printf("{\"uinput_exists\":%s,\"uinput_rw\":%s,\"uinput_errno\":%d,\"keyboards\":[",
           uinput_exists ? "true" : "false",
           uinput_rw ? "true" : "false",
           uinput_err);

    DIR *dir = opendir("/dev/input");
    if (dir) {
        struct dirent *ent;
        bool first = true;
        while ((ent = readdir(dir)) != NULL) {
            if (strncmp(ent->d_name, "event", 5) != 0) continue;
            total_ev++;
            char path[300];
            snprintf(path, sizeof(path), "/dev/input/%s", ent->d_name);
            int fd = open(path, O_RDONLY | O_NONBLOCK);
            if (fd < 0) continue;
            readable_ev++;
            char name[256];
            if (is_keyboard_fd(fd, name, sizeof(name))) {
                kb_count++;
                if (!first) putchar(',');
                first = false;
                fputs("{\"path\":", stdout);
                json_escape_print(path);
                fputs(",\"name\":", stdout);
                json_escape_print(name);
                putchar('}');
            }
            close(fd);
        }
        closedir(dir);
    }

    printf("],\"total_events\":%d,\"readable_events\":%d,\"evdev_ok\":%s}\n",
           total_ev, readable_ev, kb_count > 0 ? "true" : "false");
    fflush(stdout);
    return 0;
}

static int cmd_uinput_daemon(void) {
    install_sig_handlers();

    int fd = uinput_create();
    if (fd < 0) {
        printf("{\"ev\":\"err\",\"msg\":");
        json_escape_print(strerror(errno));
        printf(",\"errno\":%d}\n", errno);
        fflush(stdout);
        return 1;
    }

    puts("{\"ev\":\"ready\"}");
    fflush(stdout);

    char line[128];
    while (g_running && fgets(line, sizeof(line), stdin) != NULL) {
        size_t len = strlen(line);
        while (len > 0 && (line[len - 1] == '\n' || line[len - 1] == '\r')) line[--len] = '\0';
        if (len == 0) continue;

        if (strcmp(line, "QUIT") == 0) {
            puts("{\"ev\":\"bye\"}");
            fflush(stdout);
            break;
        } else if (strcmp(line, "PING") == 0) {
            puts("{\"ev\":\"pong\"}");
            fflush(stdout);
            continue;
        }

        if (run_key_cmd(fd, line) == 0) {
            fputs("{\"ev\":\"ok\",\"cmd\":", stdout);
            json_escape_print(line);
            puts("}");
        } else {
            fputs("{\"ev\":\"err\",\"cmd\":", stdout);
            json_escape_print(line);
            fputs(",\"msg\":", stdout);
            json_escape_print(strerror(errno));
            puts("}");
        }
        fflush(stdout);
    }

    ioctl(fd, UI_DEV_DESTROY);
    close(fd);
    return 0;
}

static int cmd_key_oneshot(const char *spec) {
    int fd = uinput_create();
    if (fd < 0) {
        fprintf(stderr, "uinput open failed: %s\n", strerror(errno));
        return 1;
    }
    int rc = run_key_cmd(fd, spec);
    int saved = errno;
    usleep(80000);
    ioctl(fd, UI_DEV_DESTROY);
    close(fd);
    if (rc < 0) {
        fprintf(stderr, "send failed: %s\n", strerror(saved));
        return 1;
    }
    return 0;
}

typedef struct {
    int fd;
    char path[300];
    bool down[KEY_MAX + 1];
} kb_dev_t;

static void close_devs(kb_dev_t *devs, int *count) {
    for (int i = 0; i < *count; i++) {
        if (devs[i].fd >= 0) close(devs[i].fd);
    }
    *count = 0;
}

static int scan_keyboards(kb_dev_t *devs, int max_devs) {
    DIR *dir = opendir("/dev/input");
    if (!dir) return 0;
    int count = 0;
    struct dirent *ent;
    while ((ent = readdir(dir)) != NULL && count < max_devs) {
        if (strncmp(ent->d_name, "event", 5) != 0) continue;
        char path[300];
        snprintf(path, sizeof(path), "/dev/input/%s", ent->d_name);
        int fd = open(path, O_RDONLY | O_NONBLOCK);
        if (fd < 0) continue;
        char name[256];
        if (is_keyboard_fd(fd, name, sizeof(name))) {
            memset(&devs[count], 0, sizeof(devs[count]));
            devs[count].fd = fd;
            snprintf(devs[count].path, sizeof(devs[count].path), "%s", path);
            count++;
        } else {
            close(fd);
        }
    }
    closedir(dir);
    return count;
}

static bool target_pressed(const kb_dev_t *devs, int ndevs, int target) {
    for (int d = 0; d < ndevs; d++) {
        if (target >= 0 && target <= KEY_MAX) {
            if (devs[d].down[target]) return true;
        } else if (target == -1) {
            if (devs[d].down[KEY_LEFTCTRL] || devs[d].down[KEY_RIGHTCTRL]) return true;
        } else if (target == -2) {
            if (devs[d].down[KEY_LEFTALT] || devs[d].down[KEY_RIGHTALT]) return true;
        } else if (target == -3) {
            if (devs[d].down[KEY_LEFTSHIFT] || devs[d].down[KEY_RIGHTSHIFT]) return true;
        } else if (target == -4) {
            if (devs[d].down[KEY_LEFTMETA] || devs[d].down[KEY_RIGHTMETA]) return true;
        }
    }
    return false;
}

static bool combo_active(const kb_dev_t *devs, int ndevs, const int *keys, int nkeys) {
    if (nkeys <= 0) return false;
    for (int i = 0; i < nkeys; i++) {
        if (!target_pressed(devs, ndevs, keys[i])) return false;
    }
    return true;
}

static int parse_keys(const char *s, int *out, int max_out) {
    char buf[256];
    snprintf(buf, sizeof(buf), "%s", s);
    int n = 0;
    char *tok = strtok(buf, ",");
    while (tok && n < max_out) {
        char *end = NULL;
        long v = strtol(tok, &end, 10);
        if (end != tok && ((v >= -4 && v <= -1) || (v > 0 && v <= KEY_MAX))) {
            out[n++] = (int)v;
        }
        tok = strtok(NULL, ",");
    }
    return n;
}

static int cmd_watch(int argc, char **argv) {
    install_sig_handlers();

    const char *keys_arg = NULL;
    bool hands_free = true;

    for (int i = 2; i < argc; i++) {
        if (strcmp(argv[i], "--keys") == 0 && i + 1 < argc) {
            keys_arg = argv[++i];
        } else if (strcmp(argv[i], "--hands-free") == 0 && i + 1 < argc) {
            hands_free = (strcmp(argv[++i], "0") != 0 && strcmp(argv[i], "false") != 0);
        }
    }

    if (!keys_arg) {
        puts("{\"ev\":\"err\",\"msg\":\"Missing --keys\"}");
        fflush(stdout);
        return 2;
    }

    int keys[MAX_KEYS];
    int nkeys = parse_keys(keys_arg, keys, MAX_KEYS);
    if (nkeys <= 0) {
        puts("{\"ev\":\"err\",\"msg\":\"No valid keycodes in --keys\"}");
        fflush(stdout);
        return 2;
    }

    kb_dev_t devs[MAX_DEVS];
    int ndevs = scan_keyboards(devs, MAX_DEVS);
    if (ndevs == 0) {
        puts("{\"ev\":\"err\",\"msg\":\"No readable keyboard evdev devices found (check input group or udev permissions)\"}");
        fflush(stdout);
        return 1;
    }

    printf("{\"ev\":\"ready\",\"devices\":%d,\"paths\":[", ndevs);
    for (int i = 0; i < ndevs; i++) {
        if (i > 0) putchar(',');
        json_escape_print(devs[i].path);
    }
    puts("]}");
    fflush(stdout);

    bool prev_active = false;
    bool rec_on = false;
    bool locked = false;
    bool stop_next = false;
    uint64_t t_down = 0;
    uint64_t last_tap = 0;
    uint64_t last_rescan = now_ms();

    while (g_running) {
        struct pollfd pfds[MAX_DEVS];
        for (int i = 0; i < ndevs; i++) {
            pfds[i].fd = devs[i].fd;
            pfds[i].events = POLLIN;
            pfds[i].revents = 0;
        }

        int rc = poll(pfds, (nfds_t)ndevs, 1000);
        uint64_t now = now_ms();
        bool need_rescan = false;

        if (rc > 0) {
            for (int i = 0; i < ndevs; i++) {
                if (pfds[i].revents & (POLLERR | POLLHUP | POLLNVAL)) {
                    need_rescan = true;
                    continue;
                }
                if (!(pfds[i].revents & POLLIN)) continue;

                struct input_event evs[32];
                ssize_t rd = read(devs[i].fd, evs, sizeof(evs));
                if (rd < 0) {
                    if (errno == EAGAIN || errno == EWOULDBLOCK) continue;
                    need_rescan = true;
                    continue;
                }

                size_t cnt = (size_t)rd / sizeof(struct input_event);
                for (size_t j = 0; j < cnt; j++) {
                    if (evs[j].type != EV_KEY) continue;
                    uint16_t code = evs[j].code;
                    int32_t val = evs[j].value; /* 0=up, 1=down, 2=repeat */
                    if (code > KEY_MAX) continue;

                    if (val == 1) devs[i].down[code] = true;
                    else if (val == 0) devs[i].down[code] = false;

                    /* Escape cancels active locked recording immediately */
                    if (val == 1 && code == KEY_ESC && locked) {
                        bool esc_is_target = false;
                        for (int k = 0; k < nkeys; k++) if (match_code(KEY_ESC, keys[k])) esc_is_target = true;
                        if (!esc_is_target) {
                            locked = false;
                            rec_on = false;
                            stop_next = false;
                            printf("{\"ev\":\"cancel\",\"ts\":%llu}\n", (unsigned long long)now);
                            fflush(stdout);
                            continue;
                        }
                    }

                    bool active = combo_active(devs, ndevs, keys, nkeys);

                    if (active && !prev_active) {
                        if (locked) {
                            stop_next = true;
                        } else {
                            rec_on = true;
                            t_down = now;
                            printf("{\"ev\":\"down\",\"ts\":%llu,\"locked\":false}\n", (unsigned long long)now);
                            fflush(stdout);
                        }
                    } else if (!active && prev_active) {
                        if (locked) {
                            if (stop_next) {
                                locked = false;
                                rec_on = false;
                                stop_next = false;
                                printf("{\"ev\":\"unlock_stop\",\"ts\":%llu}\n", (unsigned long long)now);
                                fflush(stdout);
                            }
                        } else if (rec_on) {
                            uint64_t held = now - t_down;
                            bool is_tap = held < 320;
                            if (hands_free && is_tap && last_tap > 0 && (now - last_tap) < 650) {
                                locked = true;
                                last_tap = 0;
                                printf("{\"ev\":\"locked\",\"ts\":%llu}\n", (unsigned long long)now);
                                fflush(stdout);
                            } else {
                                if (is_tap) last_tap = now;
                                else last_tap = 0;
                                rec_on = false;
                                printf("{\"ev\":\"up\",\"ts\":%llu,\"held_ms\":%llu,\"tap\":%s}\n",
                                       (unsigned long long)now,
                                       (unsigned long long)held,
                                       is_tap ? "true" : "false");
                                fflush(stdout);
                            }
                        }
                    }
                    prev_active = active;
                }
            }
        }

        /* Safety cap: auto-stop locked session after 10 minutes */
        if (locked && !stop_next && (now - t_down) > 600000ULL) {
            locked = false;
            rec_on = false;
            printf("{\"ev\":\"unlock_stop\",\"ts\":%llu,\"reason\":\"timeout\"}\n", (unsigned long long)now);
            fflush(stdout);
        }

        if (need_rescan || (now - last_rescan) > 15000ULL) {
            int new_devs = 0;
            DIR *d = opendir("/dev/input");
            if (d) {
                struct dirent *e;
                while ((e = readdir(d)) != NULL) {
                    if (strncmp(e->d_name, "event", 5) != 0) continue;
                    char p[300];
                    snprintf(p, sizeof(p), "/dev/input/%s", e->d_name);
                    int tfd = open(p, O_RDONLY | O_NONBLOCK);
                    if (tfd >= 0) {
                        char nm[256];
                        if (is_keyboard_fd(tfd, nm, sizeof(nm))) new_devs++;
                        close(tfd);
                    }
                }
                closedir(d);
            }
            if (need_rescan || new_devs != ndevs) {
                close_devs(devs, &ndevs);
                ndevs = scan_keyboards(devs, MAX_DEVS);
                prev_active = false;
                printf("{\"ev\":\"warn\",\"msg\":\"keyboard devices refreshed\",\"devices\":%d}\n", ndevs);
                fflush(stdout);
            }
            last_rescan = now;
        }
    }

    close_devs(devs, &ndevs);
    return 0;
}

int main(int argc, char **argv) {
    if (argc < 2) {
        fprintf(stderr, "Usage: %s <probe|uinput-daemon|key <spec>|watch --keys <codes> [--hands-free 0|1]>\n", argv[0]);
        return 2;
    }
    if (strcmp(argv[1], "probe") == 0) return cmd_probe();
    if (strcmp(argv[1], "uinput-daemon") == 0) return cmd_uinput_daemon();
    if (strcmp(argv[1], "key") == 0 && argc >= 3) return cmd_key_oneshot(argv[2]);
    if (strcmp(argv[1], "watch") == 0) return cmd_watch(argc, argv);
    fprintf(stderr, "Unknown command: %s\n", argv[1]);
    return 2;
}
