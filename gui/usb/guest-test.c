// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0

// cc -std=c11 -Wall -Wextra -Werror guest-test.c -o /tmp/guest-test && /tmp/guest-test
// No VHCI, privileged operations or USB hardware required.
#ifdef __APPLE__
#define _DARWIN_C_SOURCE 1 // mkdtemp
#endif
#define main guest_main
#include "guest.c"
#undef main
#include <assert.h>
#include <sys/wait.h>

static void send_all(int fd, const void *data, size_t len) {
    const unsigned char *bytes = data;
    while (len) {
        ssize_t n = write(fd, bytes, len);
        assert(n > 0);
        bytes += n;
        len -= n;
    }
}

static void expect_bytes(int fd, const void *data, size_t len) {
    const unsigned char *bytes = data;
    unsigned char buffer[8192];
    while (len) {
        ssize_t n = read(fd, buffer, len < sizeof(buffer) ? len : sizeof(buffer));
        assert(n > 0 && memcmp(bytes, buffer, n) == 0);
        bytes += n;
        len -= n;
    }
}

static void success(pid_t pid) {
    int status;
    assert(waitpid(pid, &status, 0) == pid && WIFEXITED(status) && WEXITSTATUS(status) == 0);
}

static void fixture(int dir, const char *name, const char *contents) {
    int fd = openat(dir, name, O_CREAT | O_TRUNC | O_WRONLY, 0600);
    assert(fd >= 0);
    send_all(fd, contents, strlen(contents));
    close(fd);
}

// Synthetic sysfs under base stands in for both VHCI and /sys/bus/usb/devices.
static void test_startup(const char *base, int dir, const char *id) {
    fixture(dir, "attach", "");
    fixture(dir, "detach", "");
    int input[2], output[2], status[2];
    assert(pipe(input) == 0 && pipe(output) == 0 && pipe(status) == 0);
    pid_t child = fork();
    assert(child >= 0);
    if (!child) {
        alarm(3);
        close(input[1]);
        close(output[0]);
        close(status[0]);
        assert(dup2(input[0], STDIN_FILENO) >= 0 && dup2(output[1], STDOUT_FILENO) >= 0);
        assert(dup2(status[1], STDERR_FILENO) >= 0);
        _exit(run(base, base, 5, 65535, id));
    }
    close(input[0]);
    close(output[1]);
    close(status[1]);
    const char ready[] = "USB_READY 24\n";
    expect_bytes(status[0], ready, sizeof(ready) - 1);
    if (id) {
        int fd = openat(dir, "attach", O_RDONLY);
        assert(fd >= 0);
        FILE *attach = fdopen(fd, "r");
        unsigned sockfd;
        assert(attach && fscanf(attach, "24 %u", &sockfd) == 1);
        fclose(attach);
        char assigned[96];
        snprintf(assigned, sizeof(assigned), "ss 0024 006 005 0000ffff %06u 4-1\n", sockfd);
        fixture(dir, "status.1", assigned);
        struct pollfd events = { status[0], POLLIN, 0 };
        assert(poll(&events, 1, 220) == 0); // Still unconfigured.
        fixture(dir, "4-1/bConfigurationValue", "1\n");
        const char enumerated[] = "USB_ENUMERATED 24\n";
        expect_bytes(status[0], enumerated, sizeof(enumerated) - 1);
        assert(poll(&events, 1, 220) == 0); // Report exactly once.
    }
    close(input[1]);
    success(child);
    char byte;
    assert(read(status[0], &byte, 1) == 0 && read(output[0], &byte, 1) == 0);
    close(status[0]);
    close(output[0]);
    assert(unlinkat(dir, "attach", 0) == 0 && unlinkat(dir, "detach", 0) == 0);
}

static void test_ports(void) {
    char base[] = "/tmp/guest-test-XXXXXX";
    assert(mkdtemp(base));
    int dir = open(base, O_RDONLY | O_DIRECTORY);
    assert(dir >= 0);
    fixture(dir, "status", "hub port sta spd dev      sockfd local_busid\n"
                          "hs  0000 005 000 00000000 000000 0-0\n"
                          "hs  0001 004 000 00000000 000000 0-0\n"
                          "ss  0008 006 005 00000100 000012 2-1\n");
    fixture(dir, "status.1", "ss  0024 004 000 00000000 000000 0-0\n");
    test_startup(base, dir, NULL);
    assert(mkdirat(dir, "4-1", 0700) == 0);
    fixture(dir, "4-1/idVendor", "cafe\n");
    fixture(dir, "4-1/idProduct", "4001\n");
    fixture(dir, "4-1/bConfigurationValue", "0\n");
    test_startup(base, dir, "CAFE:4001");
    fixture(dir, "status.1", "ss  0024 004 000 00000000 000000 0-0\n");
    int controls[2], pair[2];
    assert(pipe(controls) == 0 && socketpair(AF_UNIX, SOCK_STREAM, 0, pair) == 0);
    struct port p = { .sockfd = 19, .devid = 65535 };
    unsigned index;
    for (unsigned speed = 1; speed <= 6; speed++) {
        p.speed = speed;
        assert(select_port(dir, controls[1], &p, &index) == 0);
        assert(index == (speed >= 5) && p.number == (speed >= 5 ? 24u : 1u));
        char request[64];
        int n = snprintf(request, sizeof(request), "%u 19 65535 %u\n", p.number, speed);
        expect_bytes(controls[0], request, n);
    }
    const char *assigned = "ss 0024 006 006 0000ffff 000019 4-1\n";
    fixture(dir, "status.1", assigned);
    struct enumeration e = { .dir = dir, .devices = dir, .controller = index, .target = &p, .id = "cafe:4001" };
    assert(configured(&e));
    e.id = "cafe:0001";
    assert(!configured(&e));
    e.id = "0000:4001";
    assert(!configured(&e));
    e.id = "cafe:4001";
    fixture(dir, "status.1", "ss 0024 006 006 0000ffff 000019 4-2\n");
    assert(!configured(&e));
    fixture(dir, "status.1", assigned);
    detach_if_owned(dir, controls[1], index, &p, pair[1]);
    expect_bytes(controls[0], "24\n", 3);
    const char *other[] = {
        "ss 0024 005 000 00000000 000000 0-0\n",
        "ss 0024 006 006 0000fffe 000019 4-1\n",
        "ss 0024 006 006 0000ffff 000020 4-1\n",
        "ss 0024 006 005 0000ffff 000019 4-1\n",
        "ss 0025 006 006 0000ffff 000019 4-2\n"
    };
    for (size_t i = 0; i < sizeof(other) / sizeof(*other); i++) {
        fixture(dir, "status.1", other[i]);
        assert(!configured(&e));
        detach_if_owned(dir, controls[1], index, &p, pair[1]);
    }
    fixture(dir, "status.1", assigned);
    close(pair[0]);
    detach_if_owned(dir, controls[1], index, &p, pair[1]);
    close(pair[1]);
    close(controls[1]);
    char byte;
    assert(read(controls[0], &byte, 1) == 0);
    close(controls[0]);
    assert(unlinkat(dir, "4-1/idVendor", 0) == 0 && unlinkat(dir, "4-1/idProduct", 0) == 0);
    assert(unlinkat(dir, "4-1/bConfigurationValue", 0) == 0 && unlinkat(dir, "4-1", AT_REMOVEDIR) == 0);
    assert(unlinkat(dir, "status", 0) == 0 && unlinkat(dir, "status.1", 0) == 0);
    close(dir);
    assert(rmdir(base) == 0);
}

enum ending { INPUT_EOF, KERNEL_EOF, TERMINATE, BROKEN_OUTPUT, HALF_CLOSE };

static void test_relay(enum ending how) {
    int input[2], pair[2], output[2];
    assert(pipe(output) == 0 && socketpair(AF_UNIX, SOCK_STREAM, 0, pair) == 0);
    if (how == HALF_CLOSE) {
        // Simulate a guest that has stopped reading before the host half-closes.
        assert(socketpair(AF_UNIX, SOCK_STREAM, 0, input) == 0 && nonblocking(pair[1]) == 0);
        static const char zeros[32768];
        while (write(pair[1], zeros, sizeof(zeros)) > 0) {}
        assert(errno == EAGAIN || errno == EWOULDBLOCK);
    } else {
        assert(pipe(input) == 0);
    }
    pid_t child = fork();
    assert(child >= 0);
    if (!child) {
        alarm(6);
        close(input[1]);
        close(output[0]);
        close(pair[0]);
        assert(nonblocking(input[0]) == 0 && nonblocking(pair[1]) == 0 && nonblocking(output[1]) == 0);
        struct sigaction action = { .sa_handler = stop };
        sigemptyset(&action.sa_mask);
        assert(sigaction(SIGTERM, &action, NULL) == 0);
        int rc = relay(input[0], pair[1], output[1]);
        _exit(rc == 0 || how == BROKEN_OUTPUT ? 0 : 1);
    }
    close(input[0]);
    close(output[1]);
    close(pair[1]);
    const unsigned char request[] = { 0, 10, 13, 255, 0, 42 };
    send_all(pair[0], request, sizeof(request));
    expect_bytes(output[0], request, sizeof(request));
    if (how == INPUT_EOF) {
        // Back up host -> VHCI, then check that reverse traffic still flows.
        static unsigned char data[1024 * 1024];
        for (size_t i = 0; i < sizeof(data); i++) data[i] = (unsigned char)(i ^ (i >> 9));
        pid_t writer = fork();
        assert(writer >= 0);
        if (!writer) {
            close(pair[0]);
            close(output[0]);
            send_all(input[1], data, sizeof(data));
            _exit(0);
        }
        close(input[1]);
        struct pollfd ready = { pair[0], POLLIN, 0 };
        assert(poll(&ready, 1, 2000) == 1);
        send_all(pair[0], request, sizeof(request));
        expect_bytes(output[0], request, sizeof(request));
        expect_bytes(pair[0], data, sizeof(data));
        success(writer);
    } else if (how == KERNEL_EOF) {
        close(pair[0]);
    } else if (how == TERMINATE) {
        assert(kill(child, SIGTERM) == 0);
    } else if (how == HALF_CLOSE) {
        send_all(input[1], request, sizeof(request));
        assert(shutdown(input[1], SHUT_WR) == 0);
    } else {
        close(output[0]);
        ssize_t n = write(pair[0], request, sizeof(request));
        assert(n > 0 || (n < 0 && (errno == EPIPE || errno == ECONNRESET)));
    }
    success(child);
    if (how != INPUT_EOF) close(input[1]);
    if (how != KERNEL_EOF) close(pair[0]);
    if (how != BROKEN_OUTPUT) close(output[0]);
}

int main(void) {
    alarm(15);
    signal(SIGPIPE, SIG_IGN);
    unsigned value;
    assert(decimal("4294967295", &value) == 0 && value == UINT32_MAX);
    assert(decimal("4294967296", &value) && decimal("-1", &value) && decimal("", &value) && decimal("2x", &value));
    assert(valid_id("cafe:4001") && valid_id("0000:FfFf"));
    assert(!valid_id("cafe") && !valid_id("cafe:1") && !valid_id("cafe:40010") && !valid_id("zzzz:4001"));
    test_ports();
    test_relay(INPUT_EOF);
    test_relay(KERNEL_EOF);
    test_relay(TERMINATE);
    test_relay(BROKEN_OUTPUT);
    if (POLLRDHUP) test_relay(HALF_CLOSE);
    puts("guest tests passed");
    return 0;
}
