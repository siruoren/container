// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0

// Linux USB/IP VHCI bridge. Build with cc -std=c11 -Os -static -o guest guest.c
// Run with separate binary stdin/stdout (no tty). Only stderr carries diagnostics.
#if defined(__linux__) && !defined(_GNU_SOURCE)
#define _GNU_SOURCE // POLLRDHUP on half-closed stdin sockets
#endif
#define _POSIX_C_SOURCE 200809L
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <poll.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/socket.h>
#include <sys/stat.h>
#ifdef __linux__
#include <sys/sysmacros.h>
#endif
#include <unistd.h>

#ifndef POLLRDHUP
#define POLLRDHUP 0
#endif

// Linux 6.18 exports every controller's status[.N] and controls on controller 0.
#define VHCI_DIR "/sys/devices/platform/vhci_hcd.0"
enum { VDEV_ST_NULL = 4, VDEV_ST_USED = 6, USB_SPEED_SUPER = 5 };

struct port {
    char hub[3], busid[32];
    unsigned number, state, speed, devid, sockfd;
};

static volatile sig_atomic_t stopping;

static void stop(int signo) {
    (void)signo;
    stopping = 1;
}

static int decimal(const char *s, unsigned *value) {
    if (!*s || s[strspn(s, "0123456789")]) return -1;
    errno = 0;
    unsigned long n = strtoul(s, NULL, 10);
    if (errno || n > UINT32_MAX) return -1;
    *value = (unsigned)n;
    return 0;
}

// A VHCI root hub is usbN in sysfs and device 001 on bus N in devtmpfs.
// Check the nodes without opening any USB device or creating nodes ourselves.
static int check_nodes(DIR *controller) {
    struct dirent *entry;
    unsigned found = 0;
    while ((entry = readdir(controller))) {
        unsigned bus;
        if (strncmp(entry->d_name, "usb", 3) || decimal(entry->d_name + 3, &bus) || !bus) continue;
        char path[64];
        snprintf(path, sizeof(path), "/dev/bus/usb/%03u/001", bus);
        struct stat st;
        if (stat(path, &st) || !S_ISCHR(st.st_mode) || access(path, R_OK | W_OK)
#ifdef __linux__
            || major(st.st_rdev) != 189 || minor(st.st_rdev) != (bus - 1) * 128
#endif
        ) {
            fprintf(stderr, "VHCI root hub %s missing or inaccessible. Check devtmpfs on /dev and USB permissions.\n", path);
            return -1;
        }
        found++;
    }
    if (found) return 0;
    fprintf(stderr, "No virtual USB root hubs found under " VHCI_DIR ".\n");
    return -1;
}

static FILE *open_status(int dir, unsigned index) {
    char name[32] = "status";
    if (index) snprintf(name, sizeof(name), "status.%u", index);
    int fd = openat(dir, name, O_RDONLY);
    if (fd < 0) return NULL;
    FILE *f = fdopen(fd, "r");
    if (!f) close(fd);
    return f;
}

static int next_port(FILE *f, struct port *p) {
    char line[256];
    while (fgets(line, sizeof(line), f)) {
        // All fields except the hexadecimal device ID are zero-padded decimal.
        if (sscanf(line, "%2s %u %u %u %x %u %31s", p->hub, &p->number, &p->state,
                   &p->speed, &p->devid, &p->sockfd, p->busid) == 7 &&
            (!strcmp(p->hub, "hs") || !strcmp(p->hub, "ss"))) return 1;
    }
    return 0;
}

// speed == 0 probes without writing to either control file.
static int select_port(int dir, int attach, struct port *target, unsigned *controller) {
    unsigned hs = 0, ss = 0;
    for (unsigned i = 0; ; i++) {
        FILE *f = open_status(dir, i);
        if (!f) {
            if (i && errno == ENOENT) break;
            perror("Cannot read VHCI port status");
            return -1;
        }
        struct port p;
        while (next_port(f, &p)) {
            if (p.state != VDEV_ST_NULL) continue;
            int super = !strcmp(p.hub, "ss");
            if (super) ss++; else hs++;
            if (!target->speed || super != (target->speed >= USB_SPEED_SUPER)) continue;
            char request[64];
            int len = snprintf(request, sizeof(request), "%u %u %u %u\n",
                               p.number, target->sockfd, target->devid, target->speed);
            ssize_t n = write(attach, request, len);
            if (n < 0 && (errno == EBUSY || errno == EAGAIN)) continue;
            if (n != len) {
                if (n >= 0) errno = EIO;
                perror("VHCI attach failed");
                fclose(f);
                return -1;
            }
            target->number = p.number;
            *controller = i;
            fclose(f);
            return 0;
        }
        int error = ferror(f);
        fclose(f);
        if (error) {
            fprintf(stderr, "Cannot read VHCI port status for controller %u.\n", i);
            return -1;
        }
    }
    if (!target->speed && (hs || ss)) {
        fprintf(stderr, "VHCI ready. Free ports: USB 2.0 %u, USB 3.x %u. USB device nodes accessible.\n", hs, ss);
        return 0;
    }
    fprintf(stderr, "No free VHCI %sport available.\n",
            !target->speed ? "" : target->speed >= USB_SPEED_SUPER ? "USB 3.x " : "USB 2.0 ");
    return -1;
}

static int owned_port(int dir, unsigned controller, const struct port *target, struct port *p) {
    FILE *f = open_status(dir, controller);
    if (!f) return 0;
    int found = 0;
    while (next_port(f, p)) {
        if (p->number != target->number) continue;
        found = p->state == VDEV_ST_USED && p->devid == target->devid &&
                p->sockfd == target->sockfd && p->speed == target->speed;
        break;
    }
    fclose(f);
    return found;
}

static void detach_if_owned(int dir, int detach, unsigned controller, const struct port *target, int peer) {
    // Only USED exposes the identity. During enumeration or on read failure,
    // closing our own stream below lets vhci_rx queue VDEV_EVENT_DOWN safely.
    struct port p;
    if (!owned_port(dir, controller, target, &p)) return;
    // A reused port can even have the same numeric fd in another process.
    // VHCI shuts down our socket before making the port available again.
    struct pollfd fd = { peer, POLLIN, 0 };
    unsigned char byte;
    if (poll(&fd, 1, 0) < 0 || (fd.revents & (POLLHUP | POLLERR | POLLNVAL)) ||
        ((fd.revents & POLLIN) && recv(peer, &byte, 1, MSG_PEEK) <= 0)) return;
    char request[32];
    int len = snprintf(request, sizeof(request), "%u\n", p.number);
    if (write(detach, request, len) != len) perror("VHCI detach failed, closing stream");
}

static int valid_id(const char *id) {
    const char *hex = "0123456789abcdefABCDEF";
    return strspn(id, hex) == 4 && id[4] == ':' && strspn(id + 5, hex) == 4 && !id[9];
}

struct enumeration {
    int dir, devices;
    unsigned controller;
    const struct port *target;
    const char *id;
    atomic_int done;
};

static int attribute(int device, const char *name, char value[16]) {
    int fd = openat(device, name, O_RDONLY);
    if (fd < 0) return 0;
    ssize_t n = read(fd, value, 15);
    close(fd);
    if (n <= 0) return 0;
    if (value[n - 1] == '\n') n--;
    value[n] = '\0';
    return (int)n;
}

static int configured(const struct enumeration *e) {
    struct port p, current;
    if (!owned_port(e->dir, e->controller, e->target, &p) ||
        !strchr(p.busid, '-') || p.busid[strspn(p.busid, "0123456789-.")]) return 0;
    int device = openat(e->devices, p.busid, O_RDONLY | O_DIRECTORY);
    if (device < 0) return 0;
    char value[16];
    unsigned config;
    int match = attribute(device, "idVendor", value) == 4 && !strncasecmp(value, e->id, 4) &&
                attribute(device, "idProduct", value) == 4 && !strcasecmp(value, e->id + 5) &&
                attribute(device, "bConfigurationValue", value) && !decimal(value, &config) &&
                config > 0 && config <= UINT8_MAX;
    close(device);
    // The device may have gone away while sysfs waited for its lock.
    return match && owned_port(e->dir, e->controller, e->target, &current) && !strcmp(current.busid, p.busid);
}

// bConfigurationValue_show takes the USB device lock, which may itself be
// waiting for a URB response. Always keep the relay running independently.
static void *watch_enumeration(void *arg) {
    struct enumeration *e = arg;
    while (!atomic_load(&e->done)) {
        if (configured(e)) {
            if (!atomic_load(&e->done)) fprintf(stderr, "USB_ENUMERATED %u\n", e->target->number);
            break;
        }
        poll(NULL, 0, 100);
    }
    return NULL;
}

struct buffer {
    unsigned char data[32768];
    size_t start, end;
};

static int nonblocking(int fd) {
    int flags = fcntl(fd, F_GETFL);
    return flags < 0 ? -1 : fcntl(fd, F_SETFL, flags | O_NONBLOCK);
}

// One bounded buffer per direction. A hangup can arrive with unread bytes.
// Drain those, but do not wait indefinitely if the other side stopped reading.
static int transfer(struct pollfd *src, struct pollfd *dst, struct buffer *b) {
    int hung_up = src->revents & (POLLHUP | POLLRDHUP);
    if (!b->end && (hung_up || (src->revents & POLLIN))) {
        ssize_t n = read(src->fd, b->data, sizeof(b->data));
        if (n == 0) return 0;
        if (n < 0) return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR ? 1 : -1;
        b->end = n;
    }
    if (!b->end) return 1;
    if (hung_up && !(dst->revents & POLLOUT)) {
        struct pollfd drain = { dst->fd, POLLOUT, 0 };
        if (poll(&drain, 1, 250) <= 0) return 0;
    }
    ssize_t n = write(dst->fd, b->data + b->start, b->end - b->start);
    if (n < 0) return errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR ? 1 : -1;
    if (n == 0) return 0;
    b->start += n;
    if (b->start == b->end) b->start = b->end = 0;
    return 1;
}

static int relay(int input, int peer, int output) {
    struct buffer to_kernel = {0}, to_host = {0};
    while (!stopping) {
        struct pollfd fds[] = {
            { input, POLLRDHUP | (to_kernel.end ? 0 : POLLIN), 0 },
            { peer, POLLRDHUP | (to_host.end ? 0 : POLLIN) | (to_kernel.end ? POLLOUT : 0), 0 },
            { output, to_host.end ? POLLOUT : 0, 0 },
        };
        // Bound the race between testing stopping and entering poll().
        if (poll(fds, 3, 500) < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        for (int i = 0; i < 3; i++) {
            if (fds[i].revents & (POLLERR | POLLNVAL)) {
                errno = EIO;
                return -1;
            }
        }
        if (fds[2].revents & POLLHUP) return 0;
        int rc = transfer(&fds[0], &fds[1], &to_kernel);
        if (rc <= 0) return rc;
        rc = transfer(&fds[1], &fds[2], &to_host);
        if (rc <= 0) return rc;
    }
    return 0;
}

static int run(const char *path, const char *devices, unsigned speed, unsigned devid, const char *id) {
    DIR *dir = opendir(path);
    if (!dir) {
        fprintf(stderr, "Cannot access %s (%s). Mount sysfs and enable USB, USBIP_CORE and USBIP_VHCI_HCD in the guest kernel.\n",
                path, strerror(errno));
        return 1;
    }
    int result = 1, sockets[2] = {-1, -1}, detach = -1;
    int attach = openat(dirfd(dir), "attach", O_WRONLY);
    if (attach < 0 || (detach = openat(dirfd(dir), "detach", O_WRONLY)) < 0) {
        fprintf(stderr, "Cannot open VHCI attach/detach (%s). Run as root with writable sysfs.\n", strerror(errno));
        goto done;
    }
    // Linux 6.18 vhci_sysfs checks SOCK_STREAM. RX/TX use generic socket
    // operations. No listening socket, import handshake or external clients.
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, sockets)) {
        perror("Cannot create VHCI socket pair");
        goto done;
    }
    if (!speed && check_nodes(dir)) goto done;
    if (speed && (nonblocking(STDIN_FILENO) || nonblocking(STDOUT_FILENO) || nonblocking(sockets[1]))) {
        perror("Cannot configure USB streams");
        goto done;
    }
    struct port target = { .speed = speed, .devid = devid, .sockfd = (unsigned)sockets[0] };
    struct enumeration check = { .dir = dirfd(dir), .devices = -1, .target = &target, .id = id, .done = 0 };
    if (id && (check.devices = open(devices, O_RDONLY | O_DIRECTORY)) < 0) {
        perror("Cannot access USB devices in sysfs");
        goto done;
    }
    if (!select_port(check.dir, attach, &target, &check.controller)) {
        result = 0;
        if (speed) {
            pthread_t thread;
            int watching = 0;
            if (fprintf(stderr, "USB_READY %u\n", target.number) < 0) {
                result = 1;
            } else if (id) {
                int error = pthread_create(&thread, NULL, watch_enumeration, &check);
                if (error) {
                    fprintf(stderr, "Cannot check USB enumeration (%s).\n", strerror(error));
                    result = 1;
                } else watching = 1;
            }
            if (!result && relay(STDIN_FILENO, sockets[1], STDOUT_FILENO) < 0) {
                perror("USB stream closed");
                result = 1;
            }
            atomic_store(&check.done, 1);
            detach_if_owned(check.dir, detach, check.controller, &target, sockets[1]);
            shutdown(sockets[1], SHUT_RDWR);
            if (watching) pthread_join(thread, NULL);
        }
    }
    if (check.devices >= 0) close(check.devices);
done:
    if (sockets[0] >= 0) close(sockets[0]);
    if (sockets[1] >= 0) close(sockets[1]);
    if (attach >= 0) close(attach);
    if (detach >= 0) close(detach);
    closedir(dir);
    return result;
}

int main(int argc, char **argv) {
    unsigned speed = 0, devid = 0;
    const char *id = argc == 4 ? argv[3] : NULL;
    if (!(argc == 2 && !strcmp(argv[1], "--probe")) &&
        ((argc != 3 && argc != 4) || decimal(argv[1], &speed) || speed < 1 || speed > 6 ||
         decimal(argv[2], &devid) || (id && !valid_id(id)))) {
        fprintf(stderr, "Usage: %s --probe | SPEED DEVID [VID:PID] (Linux speed 1..6, uint32 decimal device ID, e.g. cafe:4001)\n", argv[0]);
        return 2;
    }
    struct sigaction action = { .sa_handler = stop };
    sigemptyset(&action.sa_mask);
    sigaction(SIGINT, &action, NULL);
    sigaction(SIGTERM, &action, NULL);
    sigaction(SIGHUP, &action, NULL);
    signal(SIGPIPE, SIG_IGN);
    return run(VHCI_DIR, "/sys/bus/usb/devices", speed, devid, id);
}
