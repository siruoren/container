// Copyright © 2026 Apple Inc. and the container project authors.
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//   https://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.

#import <Foundation/Foundation.h>
#import <IOKit/IOKitLib.h>
#import <IOKit/usb/IOUSBHostFamilyDefinitions.h>
#import <IOUSBHost/IOUSBHost.h>
#import <IOKit/usb/USB.h>
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

// The registry is sufficient for discovery. Never create a user client in list.
static id property(io_registry_entry_t service, CFStringRef key) {
    return CFBridgingRelease(IORegistryEntryCreateCFProperty(service, key, NULL, 0));
}

static int number(io_registry_entry_t service, CFStringRef key) {
    id value = property(service, key);
    if (![value isKindOfClass:NSNumber.class] || CFGetTypeID((__bridge CFTypeRef)value) != CFNumberGetTypeID())
        return -1;
    long long n = [value longLongValue];
    return n >= 0 && n <= INT_MAX ? (int)n : -1;
}

// USBSpeed uses tIOUSBHostConnectionSpeed. The legacy "Device Speed" has a
// different numbering, as does Linux's enum usb_device_speed.
static int linuxSpeed(int speed) {
    switch (speed) {
        case kIOUSBHostConnectionSpeedLow: return 1;
        case kIOUSBHostConnectionSpeedFull: return 2;
        case kIOUSBHostConnectionSpeedHigh: return 3;
        case kIOUSBHostConnectionSpeedSuper: return 5;
        case kIOUSBHostConnectionSpeedSuperPlus:
        case kIOUSBHostConnectionSpeedSuperPlusBy2: return 6;
        default: return 0;
    }
}

static BOOL externalPort(int type, int status, int speed) {
    return (type == kIOUSBHostPortTypeStandard || type == kIOUSBHostPortTypeC) && status >= 0 &&
           (status & kIOUSBHostPortStatusEnabled) && (status & kIOUSBHostPortStatusPortTypeMask) == type &&
           ((status & kIOUSBHostPortStatusConnectedSpeedMask) >> kIOUSBHostPortStatusConnectedSpeedPhase) == speed &&
           linuxSpeed(speed) != 0;
}

static BOOL builtIn(io_registry_entry_t entry) {
    id flag = property(entry, CFSTR("Built-In")) ?: property(entry, CFSTR("built-in"));
    return flag && (![flag isKindOfClass:NSNumber.class] || [flag boolValue]);
}

// On Intel Macs require an actual USB PCI controller (class 0x0c03) above
// the port. This also excludes virtual controllers and the internal T2 bus.
static BOOL physicalPort(io_service_t device, int speed) {
    io_registry_entry_t parent;
    if (IORegistryEntryGetParentEntry(device, kIOServicePlane, &parent) != KERN_SUCCESS) return NO;
    int type = number(device, CFSTR(kUSBHostMatchingPropertyPortType));
    int status = number(parent, CFSTR(kUSBHostPortPropertyStatus));
    id removable = property(parent, CFSTR(kUSBHostPortPropertyRemovable));
    int connector = number(parent, CFSTR(kUSBHostPortPropertyConnectorType));
    BOOL eligible = externalPort(type, status, speed) && connector != 255 && !builtIn(device) && !builtIn(parent) &&
                    (!removable || ([removable isKindOfClass:NSNumber.class] && [removable boolValue]));
    BOOL physical = NO;
    while (eligible) {
        if (IOObjectConformsTo(parent, "IOPCIDevice")) {
            NSData *code = property(parent, CFSTR("class-code"));
            if ([code isKindOfClass:NSData.class] && code.length >= 3) {
                const uint8_t *bytes = code.bytes;
                physical = bytes[1] == 0x03 && bytes[2] == 0x0c;
            }
            break;
        }
        io_registry_entry_t next;
        if (IORegistryEntryGetParentEntry(parent, kIOServicePlane, &next) != KERN_SUCCESS) break;
        IOObjectRelease(parent);
        parent = next;
    }
    IOObjectRelease(parent);
    return physical;
}

// USB mass storage (08) is excluded even when unmounted. Do not take over a
// whole composite device if a single interface is storage or a hub. MTP/PTP
// (06) and vendor-specific interfaces such as ADB (ff) remain eligible.
static BOOL allowedClass(int cls) {
    return cls >= 0 && cls <= UINT8_MAX && cls != kUSBMassStorageInterfaceClass && cls != kUSBHubClass;
}

// The registry describes the active interfaces. Check the descriptors again
// before enabling a guest-selected configuration, including alternate settings.
static BOOL allowedConfiguration(const IOUSBConfigurationDescriptor *config) {
    const IOUSBInterfaceDescriptor *interface = NULL;
    while ((interface = IOUSBGetNextInterfaceDescriptor(config, (const IOUSBDescriptorHeader *)interface))) {
        if (!allowedClass(interface->bInterfaceClass)) return NO;
    }
    return YES;
}

static BOOL eligibleInterfaces(io_service_t device) {
    io_iterator_t children;
    if (IORegistryEntryCreateIterator(device, kIOServicePlane, kIORegistryIterateRecursively, &children) != KERN_SUCCESS)
        return NO;
    io_service_t child;
    BOOL allowed = YES, seenInterface = NO;
    while ((child = IOIteratorNext(children))) {
        if (IOObjectConformsTo(child, kIOUSBHostInterfaceClassName)) {
            seenInterface = YES;
            allowed = allowedClass(number(child, CFSTR(kUSBHostMatchingPropertyInterfaceClass)));
        } else if (IOObjectConformsTo(child, "IOMedia") || IOObjectConformsTo(child, "IOBlockStorageDevice") ||
                   IOObjectConformsTo(child, kIOUSBHostDeviceClassName)) {
            // Also protect disks exposed by vendor-specific storage drivers.
            allowed = NO;
        }
        IOObjectRelease(child);
        if (!allowed) break;
    }
    allowed = allowed && seenInterface && IOIteratorIsValid(children);
    IOObjectRelease(children);
    return allowed;
}

static NSDictionary *deviceInfo(io_service_t device) {
    uint64_t entryID;
    if (!IOObjectConformsTo(device, kIOUSBHostDeviceClassName) ||
        IORegistryEntryGetRegistryEntryID(device, &entryID) != KERN_SUCCESS) return nil;
    int cls = number(device, CFSTR(kUSBHostMatchingPropertyDeviceClass));
    int speed = number(device, CFSTR(kUSBHostMatchingPropertySpeed));
    if (!allowedClass(cls) || !physicalPort(device, speed) || !eligibleInterfaces(device)) return nil;
    int vendor = number(device, CFSTR(kUSBHostMatchingPropertyVendorID));
    int product = number(device, CFSTR(kUSBHostMatchingPropertyProductID));
    NSNumber *location = property(device, CFSTR(kUSBHostPropertyLocationID));
    if (vendor < 0 || vendor > UINT16_MAX || product < 0 || product > UINT16_MAX ||
        ![location isKindOfClass:NSNumber.class] || !location.unsignedIntValue) return nil;
    NSString *name = property(device, CFSTR(kUSBHostDevicePropertyProductString));
    if (![name isKindOfClass:NSString.class] || !name.length)
        name = [NSString stringWithFormat:@"USB %04x:%04x", vendor, product];
    return @{@"id": [NSString stringWithFormat:@"%llx", entryID], @"name": name,
             @"vendorId": [NSString stringWithFormat:@"%04x", vendor],
             @"productId": [NSString stringWithFormat:@"%04x", product],
             @"location": [NSString stringWithFormat:@"0x%08x", location.unsignedIntValue],
             @"speed": @(linuxSpeed(speed))};
}

static int listDevices(void) {
    io_iterator_t devices;
    kern_return_t result = IOServiceGetMatchingServices(kIOMainPortDefault,
        IOServiceMatching(kIOUSBHostDeviceClassName), &devices);
    if (result != KERN_SUCCESS) {
        fprintf(stderr, "USB registry enumeration failed (0x%x)\n", result);
        return 1;
    }
    NSMutableArray *list = [NSMutableArray array];
    io_service_t device;
    while ((device = IOIteratorNext(devices))) {
        NSDictionary *info = deviceInfo(device);
        if (info) [list addObject:info];
        IOObjectRelease(device);
    }
    IOObjectRelease(devices);
    NSData *json = [NSJSONSerialization dataWithJSONObject:list options:0 error:NULL];
    return !json || fwrite(json.bytes, 1, json.length, stdout) != json.length || putchar('\n') == EOF;
}

// Linux USB/IP, URB phase only. All words are big endian except the 8-byte
// USB setup packet, whose fields stay in USB little endian order on macOS.
enum { CmdSubmit = 1, CmdUnlink = 2, RetSubmit = 3, RetUnlink = 4 };
enum { ShortNotOK = 0x01, IsoASAP = 0x02, ZeroPacket = 0x40 };
enum { MaxTransfer = 8 << 20, MaxBuffered = 32 << 20, MaxPending = 256, MaxIsoPackets = 1024 };
typedef struct {
    uint32_t command, sequence, device, direction, endpoint;
    uint32_t flags, length, frame, packets, interval;
    IOUSBDeviceRequest setup;
} Header;
_Static_assert(sizeof(Header) == 48 && offsetof(Header, setup) == 40, "USB/IP wire header");

typedef struct { uint32_t offset, length, actual, status; } IsoPacket;

static BOOL validSubmit(Header h) {
    uint32_t packets = ntohl(h.packets);
    return ntohl(h.command) == CmdSubmit && ntohl(h.direction) <= 1 && ntohl(h.endpoint) <= 15 &&
           ntohl(h.length) <= MaxTransfer && (packets <= MaxIsoPackets || packets == UINT32_MAX);
}

// Linux errno values on the wire are independent of the Darwin ABI.
enum { IOFailure = -5, NoMemory = -12, AccessDenied = -13, Busy = -16, NoDevice = -19,
       Invalid = -22, Stall = -32, Overflow = -75, ShortTransfer = -121, Unsupported = -95,
       Cancelled = -104, TimedOut = -110 };

static int linuxStatus(IOReturn code) {
    switch (code) {
        case kIOReturnSuccess: return 0;
        case kIOReturnBadArgument: return Invalid;
        case kIOReturnExclusiveAccess:
        case kIOReturnBusy: return Busy;
        case kIOUSBTransactionReturned:
        case kIOReturnAborted: return Cancelled;
        case kIOReturnOverrun: return Overflow;
        case kIOUSBTransactionTimeout:
        case kIOReturnTimeout:
        case kIOReturnNotResponding: return TimedOut;
        case kIOReturnNoDevice:
        case kIOReturnOffline:
        case kIOReturnNotAttached: return NoDevice;
        case kIOReturnNoMemory:
        case kIOReturnNoResources: return NoMemory;
        case kIOReturnNotPermitted:
        case kIOReturnNotPrivileged: return AccessDenied;
        case kIOReturnUnsupported: return Unsupported;
        case kIOUSBEndpointNotFound:
        case kIOUSBPipeStalled:
        case kUSBHostReturnPipeStalled: return Stall;
        default: return IOFailure;
    }
}

static int reportError(const char *operation, NSError *error) {
    fprintf(stderr, "USB %s failed (0x%x) %s\n", operation, (unsigned)error.code,
            error.localizedDescription.UTF8String ?: "unknown I/O error");
    return error ? linuxStatus((IOReturn)error.code) : IOFailure;
}

// Keep the sequence number and start frame in network order for replies.
@interface Transfer : NSObject
@property uint32_t sequence, frame, flags, length;
@property uint8_t address;
@property BOOL input, active, cancelled;
@property IOUSBDeviceRequest setup;
@property (strong) NSMutableData *data;
@property (strong) IOUSBHostPipe *pipe;
@end
@implementation Transfer
@end

// The GUI's authorized process has no binary stdio. In that case connect to
// its single-use, private AF_UNIX socket after acquiring the device. No listener
// or handshake is created here. Check both the path owner and the live peer.
static BOOL bridgePath(const char *path, uid_t *owner) {
    const char prefix[] = "/private/tmp/container-usb-";
    if (strncmp(path, prefix, sizeof(prefix) - 1) || strlen(path) >= sizeof(((struct sockaddr_un *)0)->sun_path))
        return NO;
    const char *suffix = path + sizeof(prefix) - 1;
    const char *slash = strchr(suffix, '/');
    if (!slash || slash == suffix || strcmp(slash, "/bridge.sock")) return NO;
    char directory[sizeof(((struct sockaddr_un *)0)->sun_path)];
    memcpy(directory, path, slash - path);
    directory[slash - path] = 0;
    struct stat dir, file;
    if (lstat(directory, &dir) || !S_ISDIR(dir.st_mode) || (dir.st_mode & 077) ||
        lstat(path, &file) || !S_ISSOCK(file.st_mode) || file.st_uid != dir.st_uid ||
        (geteuid() && dir.st_uid != geteuid())) return NO;
    *owner = dir.st_uid;
    return YES;
}

static int connectBridge(const char *path, uid_t owner) {
    struct sockaddr_un address = {.sun_len = sizeof(address), .sun_family = AF_UNIX};
    if (strlcpy(address.sun_path, path, sizeof(address.sun_path)) >= sizeof(address.sun_path)) return -1;
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (fd == -1) { perror("USB local socket"); return -1; }
    uid_t uid;
    gid_t gid;
    if (connect(fd, (struct sockaddr *)&address, sizeof(address)) || getpeereid(fd, &uid, &gid) || uid != owner) {
        fprintf(stderr, "Unable to connect to the private USB bridge or verify its owner\n");
        close(fd);
        return -1;
    }
    // Both standard descriptors refer to the same full-duplex stream. The
    // helper's original stderr remains separate for diagnostics and readiness.
    if (dup2(fd, STDIN_FILENO) < 0 || dup2(fd, STDOUT_FILENO) < 0) {
        perror("USB bridge dup2");
        close(fd);
        return -1;
    }
    if (fd != STDIN_FILENO && fd != STDOUT_FILENO) close(fd);
    return 0;
}

@interface USBSession : NSObject {
    dispatch_queue_t _state, _io;
    dispatch_source_t _reader, _writer;
    dispatch_semaphore_t _finished;
    NSMutableData *_input, *_output;
    NSUInteger _written, _allocated;
    NSMutableArray<Transfer *> *_pending;
    BOOL _stopped, _pumping;
    int _result;
    IOUSBHostDevice *_device;
    NSMutableDictionary<NSNumber *, IOUSBHostInterface *> *_interfaces;
    NSMutableDictionary<NSNumber *, IOUSBHostPipe *> *_pipes;
    BOOL _captured, _configured;
    uint8_t _originalConfiguration;
}
- (int)run:(io_service_t)service socketPath:(const char *)path;
- (void)receive:(const void *)bytes length:(NSUInteger)length;
- (void)finish:(Transfer *)transfer status:(int)status count:(NSUInteger)count;
- (void)start:(Transfer *)transfer;
- (void)abort:(Transfer *)transfer;
- (void)stop:(int)result;
@end

@implementation USBSession
- (instancetype)init {
    if ((self = [super init])) {
        _state = dispatch_queue_create("container.usb.session", DISPATCH_QUEUE_SERIAL);
        _io = dispatch_queue_create("container.usb.completions", DISPATCH_QUEUE_SERIAL);
        _finished = dispatch_semaphore_create(0);
        _pending = [NSMutableArray array];
        _input = [NSMutableData data];
        _output = [NSMutableData data];
        _interfaces = [NSMutableDictionary dictionary];
        _pipes = [NSMutableDictionary dictionary];
    }
    return self;
}

// Never block the session queue on a slow consumer. A stalled bridge must
// still react to removal, termination signals and cancellation.
- (void)flushOutput {
    while (!_stopped && _written < _output.length) {
        ssize_t n = write(STDOUT_FILENO, (const uint8_t *)_output.bytes + _written, _output.length - _written);
        if (n > 0) { _written += n; continue; }
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 && errno == EAGAIN) {
            if (!_writer) {
                _writer = dispatch_source_create(DISPATCH_SOURCE_TYPE_WRITE, STDOUT_FILENO, 0, _state);
                dispatch_source_set_event_handler(_writer, ^{ @autoreleasepool { [self flushOutput]; } });
                dispatch_resume(_writer);
            }
            return;
        }
        perror("USB/IP output");
        [self stop:1];
        return;
    }
    if (_writer) { dispatch_source_cancel(_writer); _writer = nil; }
    _written = 0;
    _output.length = 0;
}

- (void)reply:(uint32_t)command sequence:(uint32_t)sequence status:(int)status
        count:(NSUInteger)count frame:(uint32_t)frame data:(NSData *)data iso:(NSData *)iso {
    if (_stopped) return;
    uint32_t packets = (uint32_t)(iso.length / sizeof(IsoPacket));
    Header reply = {.command = htonl(command), .sequence = sequence, .flags = htonl((uint32_t)status),
                    .length = htonl((uint32_t)count), .frame = frame,
                    .packets = htonl(packets), .interval = htonl(packets)};
    if (_written && _output.length > MaxBuffered / 2) {
        [_output replaceBytesInRange:NSMakeRange(0, _written) withBytes:NULL length:0];
        _written = 0;
    }
    if (_output.length + sizeof(reply) + (data ? count : 0) + iso.length > MaxBuffered) {
        fprintf(stderr, "USB/IP output queue limit exceeded\n");
        [self stop:1];
        return;
    }
    [_output appendBytes:&reply length:sizeof(reply)];
    if (data && count) [_output appendBytes:data.bytes length:count];
    if (iso) [_output appendData:iso];
    if (!_writer) [self flushOutput];
}

- (Transfer *)find:(uint32_t)sequence {
    for (Transfer *t in _pending) if (t.sequence == sequence) return t;
    return nil;
}

// IOUSBHost can abort a pipe, but cannot abort a single request on it.
// Keep one active transfer per endpoint address (EP0 shares both directions).
- (void)pump:(uint8_t)address {
    // A synchronous standard request or immediate error can call finish:
    // inline. Drain such completions iteratively on the serial session queue.
    if (_pumping) return;
    _pumping = YES;
    while (!_stopped) {
        Transfer *next = nil;
        for (Transfer *t in _pending) {
            if (t.address == address) { next = t; break; }
        }
        if (!next || next.active) break;
        next.active = YES;
        [self start:next];
    }
    _pumping = NO;
}

- (void)finish:(Transfer *)t status:(int)status count:(NSUInteger)count {
    if (_stopped || ![_pending containsObject:t]) return;
    [_pending removeObjectIdenticalTo:t];
    _allocated -= t.length;
    if (!t.cancelled) {
        if (count > t.length) { status = Overflow; count = 0; }
        if (!status && t.input && count < t.length && (t.flags & ShortNotOK)) status = ShortTransfer;
        [self reply:RetSubmit sequence:t.sequence status:status count:count frame:t.frame
               data:t.input ? t.data : nil iso:nil];
    }
    [self pump:t.address];
}

- (void)unlink:(Header)h {
    Transfer *t = [self find:h.flags]; // CMD_UNLINK stores the target seqnum at offset 20.
    int status = 0; // RET_SUBMIT already won the race.
    if (t && !t.cancelled) {
        t.cancelled = YES;
        status = Cancelled;
        if (t.active) [self abort:t];
        else [self finish:t status:Cancelled count:0];
    }
    [self reply:RetUnlink sequence:h.sequence status:status count:0 frame:0 data:nil iso:nil];
}

- (void)submit:(Header)h payload:(const uint8_t *)payload packets:(uint32_t)packets {
    uint32_t length = ntohl(h.length), flags = ntohl(h.flags), ep = ntohl(h.endpoint);
    BOOL input = ntohl(h.direction) == 1;
    int error = 0;
    NSMutableData *iso = nil;
    if (packets) {
        // Consume the descriptors even for unsupported ISO. Linux expects one
        // descriptor per packet on error and no data for zero actual lengths.
        iso = [NSMutableData dataWithBytes:payload + (input ? 0 : length) length:packets * sizeof(IsoPacket)];
        IsoPacket *entries = iso.mutableBytes;
        for (uint32_t i = 0; i < packets; i++) {
            entries[i].actual = 0;
            entries[i].status = htonl((uint32_t)Unsupported);
        }
        error = Unsupported;
    } else if (flags & IsoASAP) error = Unsupported;
    else if (!ep && (length != h.setup.wLength || (length && input != !!(h.setup.bmRequestType & 0x80)))) error = Invalid;
    else if (_pending.count >= MaxPending || _allocated + length > MaxBuffered) error = NoMemory;
    if (error) {
        [self reply:RetSubmit sequence:h.sequence status:error count:0 frame:h.frame data:nil iso:iso];
        return;
    }
    Transfer *t = [Transfer new];
    t.sequence = h.sequence;
    t.frame = h.frame;
    t.flags = flags;
    t.input = input;
    t.address = ep ? (uint8_t)(ep | (input ? 0x80 : 0)) : 0;
    t.setup = h.setup;
    t.length = length;
    if (length) t.data = input ? [NSMutableData dataWithLength:length] : [NSMutableData dataWithBytes:payload length:length];
    _allocated += length;
    [_pending addObject:t];
    [self pump:t.address];
}

- (void)receive:(const void *)bytes length:(NSUInteger)length {
    [_input appendBytes:bytes length:length];
    NSUInteger offset = 0;
    while (!_stopped && _input.length - offset >= sizeof(Header)) {
        const uint8_t *cursor = (const uint8_t *)_input.bytes + offset;
        Header h;
        memcpy(&h, cursor, sizeof(h));
        uint32_t command = ntohl(h.command);
        if (command == CmdUnlink) {
            [self unlink:h];
            offset += sizeof(h);
            continue;
        }
        uint32_t size = ntohl(h.length), packets = ntohl(h.packets);
        if (packets == UINT32_MAX) packets = 0; // also accept the documented non-ISO sentinel
        if (!validSubmit(h) || [self find:h.sequence]) {
            fprintf(stderr, "Invalid USB/IP header or transfer limit exceeded (sequence %u)\n", ntohl(h.sequence));
            [self stop:1]; // Cannot determine a safe next frame boundary.
            return;
        }
        NSUInteger frameSize = sizeof(h) + (h.direction ? 0 : size) + packets * sizeof(IsoPacket);
        if (_input.length - offset < frameSize) break;
        [self submit:h payload:cursor + sizeof(h) packets:packets];
        offset += frameSize;
    }
    if (offset) [_input replaceBytesInRange:NSMakeRange(0, offset) withBytes:NULL length:0];
}

- (void)closeInterfaces {
    [_pipes removeAllObjects];
    for (IOUSBHostInterface *interface in _interfaces.allValues) [interface destroy];
    [_interfaces removeAllObjects];
}

// configureWithValue: may return before all interface services appear. Only
// inspect direct children of this device, including unregistered interfaces.
- (int)openInterfaces:(uint8_t)value expected:(uint8_t)count {
    for (int attempt = 0; attempt < 50 && _interfaces.count < count; attempt++) {
        if (attempt) usleep(10000);
        io_iterator_t children;
        if (IORegistryEntryGetChildIterator(_device.ioService, kIOServicePlane, &children) != KERN_SUCCESS)
            return NoDevice;
        io_service_t child;
        int error = 0;
        while ((child = IOIteratorNext(children))) {
            if (IOObjectConformsTo(child, kIOUSBHostInterfaceClassName) &&
                number(child, CFSTR(kUSBHostMatchingPropertyConfigurationValue)) == value) {
                int index = number(child, CFSTR(kUSBHostMatchingPropertyInterfaceNumber));
                if (index < 0 || index > UINT8_MAX) error = Invalid;
                else if (!_interfaces[@(index)]) {
                    NSError *failure = nil;
                    IOUSBHostInterface *interface = [[IOUSBHostInterface alloc]
                        initWithIOService:child options:IOUSBHostObjectInitOptionsNone queue:_io
                        error:&failure interestHandler:nil];
                    if (!interface) error = reportError("interface open", failure);
                    else _interfaces[@(index)] = interface;
                }
            }
            IOObjectRelease(child);
            if (error) break;
        }
        IOObjectRelease(children);
        if (error) return error;
    }
    if (_interfaces.count == count) return 0;
    fprintf(stderr, "USB configuration %u did not publish the expected %u interfaces\n", value, count);
    return TimedOut;
}

- (int)configure:(uint8_t)value {
    for (Transfer *t in _pending) if (t.address) return Busy;
    uint8_t count = 0;
    NSError *error = nil;
    if (value) {
        const IOUSBConfigurationDescriptor *config = [_device configurationDescriptorWithConfigurationValue:value error:&error];
        if (!config || config->bConfigurationValue != value) return Stall;
        if (!allowedConfiguration(config)) return Unsupported;
        count = config->bNumInterfaces;
    }
    [self closeInterfaces];
    // Keep macOS class drivers from racing the guest to newly created interfaces.
    if (![_device configureWithValue:value matchInterfaces:NO error:&error])
        return reportError("configuration", error);
    _configured = YES;
    int status = [self openInterfaces:value expected:count];
    if (status) [self closeInterfaces];
    return status;
}

- (int)selectInterface:(uint8_t)index alternate:(uint8_t)alternate {
    IOUSBHostInterface *interface = _interfaces[@(index)];
    if (!interface) return Stall;
    for (Transfer *t in _pending) if (t.pipe.hostInterface == interface) return Busy;
    for (NSNumber *address in _pipes.allKeys) {
        if (_pipes[address].hostInterface == interface) [_pipes removeObjectForKey:address];
    }
    NSError *error = nil;
    if (![interface selectAlternateSetting:alternate error:&error]) return reportError("alternate setting", error);
    return 0;
}

- (int)resolvePipe:(uint8_t)address {
    if (_pipes[@(address)]) return 0;
    for (IOUSBHostInterface *interface in _interfaces.allValues) {
        const IOUSBConfigurationDescriptor *config = interface.configurationDescriptor;
        const IOUSBInterfaceDescriptor *desc = interface.interfaceDescriptor;
        if (!config || !desc) return NoDevice;
        const IOUSBEndpointDescriptor *ep = NULL;
        while ((ep = IOUSBGetNextEndpointDescriptor(config, desc, (const IOUSBDescriptorHeader *)ep))) {
            if (ep->bEndpointAddress != address) continue;
            uint8_t type = IOUSBGetEndpointType(ep);
            if (type != kIOUSBEndpointTypeBulk && type != kIOUSBEndpointTypeInterrupt) return Unsupported;
            NSError *error = nil;
            IOUSBHostPipe *pipe = [interface copyPipeWithAddress:address error:&error];
            if (!pipe) return reportError("pipe open", error);
            _pipes[@(address)] = pipe;
            return 0;
        }
    }
    return Stall;
}

- (int)clearHalt:(uint8_t)address {
    for (Transfer *t in _pending) if (t.address == address) return Busy;
    int status = [self resolvePipe:address];
    if (status) return status;
    NSError *error = nil;
    if (![_pipes[@(address)] clearStallWithError:&error]) return reportError("clear stall", error);
    return 0;
}

// Route requests that change macOS endpoint state through the framework.
// SET_ADDRESS belongs to the virtual bus. Never renumber the physical device.
- (BOOL)handleStandardRequest:(Transfer *)t {
    IOUSBDeviceRequest r = t.setup;
    if ((r.bmRequestType & kIOUSBDeviceRequestTypeMask) != kIOUSBDeviceRequestTypeStandard) return NO;
    int status = Invalid;
    NSUInteger count = 0;
    switch (r.bRequest) {
        case kIOUSBDeviceRequestSetAddress:
            if (!r.bmRequestType && !r.wLength && !r.wIndex && r.wValue <= 127) status = 0;
            break;
        case kIOUSBDeviceRequestSetConfiguration:
            if (!r.bmRequestType && !r.wLength && !r.wIndex && r.wValue <= UINT8_MAX)
                status = [self configure:(uint8_t)r.wValue];
            break;
        case kIOUSBDeviceRequestSetInterface:
            if (r.bmRequestType == 1 && !r.wLength && r.wIndex <= UINT8_MAX && r.wValue <= UINT8_MAX)
                status = [self selectInterface:(uint8_t)r.wIndex alternate:(uint8_t)r.wValue];
            break;
        case kIOUSBDeviceRequestClearFeature:
            if (r.bmRequestType != 2 || r.wValue) return NO;
            if (!r.wLength && !(r.wIndex & ~0x8f) && (r.wIndex & 15)) status = [self clearHalt:(uint8_t)r.wIndex];
            break;
        case kIOUSBDeviceRequestGetDescriptor: {
            if (r.bmRequestType != 0x80 || r.wValue != (kIOUSBDescriptorTypeDevice << 8) || r.wIndex) return NO;
            const IOUSBDeviceDescriptor *desc = _device.deviceDescriptor;
            if (!desc) return NO;
            count = MIN(t.length, sizeof(*desc));
            if (count) memcpy(t.data.mutableBytes, desc, count);
            status = 0;
            break;
        }
        default: return NO;
    }
    [self finish:t status:status count:count];
    return YES;
}

- (void)complete:(Transfer *)t code:(IOReturn)code count:(NSUInteger)count zeroPacket:(BOOL)zeroPacket {
    if (_stopped) return;
    int status = code == kIOReturnUnderrun && t.input ? 0 : linuxStatus(code);
    if (!t.cancelled && !status && zeroPacket && count == t.length) {
        // Linux URB_ZERO_PACKET terminates an exact multiple of the max packet size.
        NSError *error = nil;
        BOOL sent = [t.pipe enqueueIORequestWithData:nil completionTimeout:0 error:&error
            completionHandler:^(IOReturn result, __unused NSUInteger unused) {
                dispatch_async(self->_state, ^{ @autoreleasepool {
                    [self finish:t status:linuxStatus(result) count:count];
                } });
            }];
        if (sent) return;
        status = reportError("zero-length packet", error);
    }
    [self finish:t status:status count:count];
}

- (void)start:(Transfer *)t {
    BOOL zeroPacket = NO;
    if (!t.address) {
        if ([self handleStandardRequest:t]) return;
    } else {
        int status = [self resolvePipe:t.address];
        if (status) { [self finish:t status:status count:0]; return; }
        t.pipe = _pipes[@(t.address)];
        if (!t.input && t.length && (t.flags & ZeroPacket)) {
            const IOUSBEndpointDescriptor *ep = &t.pipe.descriptors->descriptor;
            uint16_t size = ep->wMaxPacketSize & 0x7ff;
            zeroPacket = IOUSBGetEndpointType(ep) == kIOUSBEndpointTypeBulk && size && t.length % size == 0;
        }
    }
    IOUSBHostCompletionHandler completed = ^(IOReturn code, NSUInteger count) {
        dispatch_async(self->_state, ^{ @autoreleasepool {
            [self complete:t code:code count:count zeroPacket:zeroPacket];
        } });
    };
    NSError *error = nil;
    BOOL sent;
    if (t.address) {
        // Interrupt pipes require a zero timeout. The guest cancels timed-out URBs.
        sent = [t.pipe enqueueIORequestWithData:t.data completionTimeout:0 error:&error completionHandler:completed];
    } else {
        // Preserve raw descriptor bytes (configuration, string, BOS, HID, ...)
        // and class/vendor-specific control transfers, including short reads.
        sent = [_device enqueueDeviceRequest:t.setup data:t.data completionTimeout:5 error:&error completionHandler:completed];
    }
    if (!sent) [self finish:t status:reportError("submit", error) count:0];
}

- (void)abort:(Transfer *)t {
    NSError *error = nil;
    BOOL ok = t.address ? [t.pipe abortWithOption:IOUSBHostAbortOptionAsynchronous error:&error]
                        : [_device abortDeviceRequestsWithOption:IOUSBHostAbortOptionAsynchronous error:&error];
    // An already completed URB can still have a callback waiting on _state.
    // Leave its buffer and endpoint reserved until the callback runs.
    if (!ok) reportError("abort", error);
}

- (void)stop:(int)result {
    if (_stopped) return;
    _stopped = YES;
    _result = result;
    if (_reader) { dispatch_source_cancel(_reader); _reader = nil; }
    if (_writer) { dispatch_source_cancel(_writer); _writer = nil; }
    // Synchronous aborts are safe here because completions run on _io and
    // never wait for _state. Keep buffers alive until the host has stopped DMA.
    for (Transfer *t in _pending) {
        if (!t.active) continue;
        if (t.address) [t.pipe abortWithOption:IOUSBHostAbortOptionSynchronous error:NULL];
        else [_device abortDeviceRequestsWithOption:IOUSBHostAbortOptionSynchronous error:NULL];
    }
    [_pending removeAllObjects];
    [self closeInterfaces];
    // DeviceCapture resets and rematches drivers on destroy. A normal client
    // needs to restore matching if the guest changed the configuration.
    if (!_captured && _configured) {
        NSError *error = nil;
        if (![_device configureWithValue:_originalConfiguration matchInterfaces:YES error:&error])
            reportError("restore configuration", error);
    }
    [_device destroy];
    _device = nil;
    dispatch_semaphore_signal(_finished);
}

- (void)readInput {
    if (_stopped) return;
    uint8_t buffer[65536];
    ssize_t n = read(STDIN_FILENO, buffer, sizeof(buffer));
    if (n > 0) [self receive:buffer length:(NSUInteger)n];
    else if (!n) {
        if (_input.length) fprintf(stderr, "Truncated USB/IP request\n");
        [self stop:_input.length ? 1 : 0];
    } else if (errno != EINTR && errno != EAGAIN) {
        perror("USB/IP input");
        [self stop:1];
    }
}

- (void)open:(io_service_t)service {
    __weak USBSession *weakSelf = self;
    IOUSBHostInterestHandler interest = ^(__unused IOUSBHostObject *object, uint32_t message, __unused void *argument) {
        USBSession *session = weakSelf;
        if (!session) return;
        if (message == kIOMessageServiceIsTerminated || message == kIOMessageServiceIsRequestingClose ||
            message == kUSBHostMessageDeviceIsRequestingClose || message == kUSBHostMessageControllerException) {
            dispatch_async(session->_state, ^{
                if (!session->_stopped) fprintf(stderr, "USB device disconnected or ownership revoked\n");
                [session stop:1];
            });
        }
    };
    _captured = geteuid() == 0;
    NSError *error = nil;
    _device = [[IOUSBHostDevice alloc] initWithIOService:service
        options:_captured ? IOUSBHostObjectInitOptionsDeviceCapture : IOUSBHostObjectInitOptionsNone
        queue:_io error:&error interestHandler:interest];
    if (!_device) {
        reportError(_captured ? "DeviceCapture" : "device open", error);
        if (!_captured) fprintf(stderr, "Close applications using this device. Driver-owned devices may require privileged capture.\n");
        [self stop:1];
        return;
    }
    const IOUSBConfigurationDescriptor *config = _device.configurationDescriptor;
    _originalConfiguration = config ? config->bConfigurationValue : 0;
}

- (void)startTransport:(const char *)path owner:(uid_t)owner {
    if (path && connectBridge(path, owner) < 0) { [self stop:1]; return; }
    for (int fd = STDIN_FILENO; fd <= STDOUT_FILENO; fd++) {
        int flags = fcntl(fd, F_GETFL);
        if (flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) == -1) {
            perror("USB/IP transport");
            [self stop:1];
            return;
        }
    }
    _reader = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, STDIN_FILENO, 0, _state);
    dispatch_source_set_event_handler(_reader, ^{ @autoreleasepool { [self readInput]; } });
    dispatch_resume(_reader);
    fputs("USB_HOST_READY\n", stderr);
    fflush(stderr);
}

- (int)run:(io_service_t)service socketPath:(const char *)path {
    uid_t owner = 0;
    if (path && !bridgePath(path, &owner)) {
        fprintf(stderr, "Expected a private GUI-owned USB bridge socket\n");
        return 1;
    }
    signal(SIGPIPE, SIG_IGN);
    NSMutableArray *sources = [NSMutableArray array];
    for (NSNumber *sig in @[@(SIGTERM), @(SIGINT), @(SIGHUP)]) {
        signal(sig.intValue, SIG_IGN);
        dispatch_source_t source = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, sig.intValue, 0, _state);
        dispatch_source_set_event_handler(source, ^{ [self stop:0]; });
        [sources addObject:source];
        dispatch_resume(source);
    }
    dispatch_sync(_state, ^{
        if (!self->_stopped) [self open:service];
        if (!self->_stopped) [self startTransport:path owner:owner];
    });
    dispatch_semaphore_wait(_finished, DISPATCH_TIME_FOREVER);
    for (dispatch_source_t source in sources) dispatch_source_cancel(source);
    return _result;
}
@end

static int attach(const char *identifier, const char *path) {
    size_t n = strlen(identifier);
    if (!n || n > 16 || strspn(identifier, "0123456789abcdefABCDEF") != n) {
        fprintf(stderr, "Expected a hexadecimal USB registry entry ID without a prefix\n");
        return 2;
    }
    uint64_t entryID = strtoull(identifier, NULL, 16);
    io_service_t service = IOServiceGetMatchingService(kIOMainPortDefault, IORegistryEntryIDMatching(entryID));
    int result = 1;
    // Verify the original live service again. Never fall back to a new device
    // with the same VID/PID, location or display name after a disconnect.
    if (service && deviceInfo(service)) result = [[USBSession new] run:service socketPath:path];
    else fprintf(stderr, "USB device %s unavailable or ineligible. Only verified external devices without hub or mass storage interfaces are allowed.\n", identifier);
    if (service) IOObjectRelease(service);
    return result;
}

// Use the production parser, endpoint scheduler and response encoder. Replace
// only the hardware operations and the stdout sink. No registry access here.
@interface TestSession : USBSession
- (int)selftest;
@end

@implementation TestSession
- (void)start:(Transfer *)t { (void)t; }
- (void)abort:(Transfer *)t { (void)t; }
- (void)flushOutput {}

#define CHECK(condition) do { if (!(condition)) { \
    fprintf(stderr, "USB selftest failed on line %d (%s)\n", __LINE__, #condition); return 1; \
} } while (0)

- (int)selftest {
    CHECK(!allowedClass(0x08) && !allowedClass(0x09) && !allowedClass(-1));
    CHECK(allowedClass(0) && allowedClass(0x06) && allowedClass(0xff));
    struct {
        IOUSBConfigurationDescriptor config;
        IOUSBInterfaceDescriptor mtp, adb;
    } composite = {
        .config = {9, 2, sizeof(composite), 2, 1, 0, 0x80, 50},
        .mtp = {9, 4, 0, 0, 0, 0x06, 1, 1, 0},
        .adb = {9, 4, 1, 0, 0, 0xff, 0x42, 1, 0},
    };
    CHECK(allowedConfiguration(&composite.config));
    composite.adb.bInterfaceClass = 0x08;
    CHECK(!allowedConfiguration(&composite.config));
    composite.config.bNumInterfaces = 1;
    composite.adb.bInterfaceNumber = 0;
    composite.adb.bAlternateSetting = 1;
    CHECK(!allowedConfiguration(&composite.config));
    CHECK(linuxSpeed(1) == 2 && linuxSpeed(2) == 1 && linuxSpeed(3) == 3 && linuxSpeed(4) == 5);
    CHECK(linuxSpeed(5) == 6 && linuxSpeed(6) == 6 && !linuxSpeed(7));
    CHECK(externalPort(5, 0x1305, 3) && externalPort(0, 0x1100, 1));
    CHECK(!externalPort(-1, -1, 3) && !externalPort(5, 0x1302, 3) && !externalPort(2, 0x1302, 3));
    CHECK(!externalPort(1, 0x1301, 3) && !externalPort(0, 0x1300, 2));
    CHECK(linuxStatus(kUSBHostReturnPipeStalled) == -32 && linuxStatus(kIOReturnTimeout) == -110);

    // Split GET_DESCRIPTOR header, short IN payload, zero reply padding.
    const uint8_t get[48] = { [3] = 1, [4] = 0x12, [7] = 0x34, [11] = 9, [15] = 1,
                              [27] = 64, [32] = 255, 255, 255, 255, [40] = 0x80, 6, 0, 1, 0, 0, 64, 0 };
    [self receive:get length:17];
    CHECK(!_pending.count && !_output.length);
    [self receive:get + 17 length:31];
    Transfer *control = _pending.firstObject;
    CHECK(control.active && control.input && !control.address && control.length == 64);
    CHECK(control.setup.wValue == 0x100 && control.setup.wLength == 64);
    memcpy(control.data.mutableBytes, "usb", 3);
    [self finish:control status:0 count:3];
    const uint8_t response[51] = { [3] = 3, [4] = 0x12, [7] = 0x34, [27] = 3, [48] = 'u', 's', 'b' };
    CHECK(_output.length == sizeof(response) && !memcmp(_output.bytes, response, sizeof(response)));
    _output.length = 0;

    Header out = {.command = htonl(1), .sequence = htonl(7), .endpoint = htonl(2), .length = htonl(4)};
    [self receive:&out length:sizeof(out)];
    [self receive:"ab" length:2];
    CHECK(!_pending.count);
    [self receive:"cd" length:2];
    Transfer *first = _pending.firstObject;
    CHECK(first.active && first.address == 2 && !memcmp(first.data.bytes, "abcd", 4));
    Header requests[3] = {out, out, out};
    for (int i = 0; i < 3; i++) { requests[i].sequence = htonl(8 + i); requests[i].length = 0; }
    requests[2].direction = htonl(1);
    [self receive:requests length:sizeof(requests)];
    CHECK(_pending.count == 4 && !_pending[1].active && !_pending[2].active && _pending[3].active);
    CHECK(_pending[3].address == 0x82);
    Header unlink = {.command = htonl(2), .sequence = htonl(11), .flags = htonl(8)};
    [self receive:&unlink length:sizeof(unlink)]; // queued
    CHECK(_pending.count == 3 && first.active && !first.cancelled);
    unlink.flags = htonl(7);
    unlink.sequence = htonl(12);
    [self receive:&unlink length:sizeof(unlink)]; // active
    CHECK(first.cancelled && !_pending[1].active);
    [self finish:first status:Cancelled count:0];
    CHECK(_pending.firstObject.active && _pending.firstObject.sequence == htonl(9));
    unlink.sequence = htonl(13);
    [self receive:&unlink length:sizeof(unlink)]; // cancellation lost the race
    const Header *replies = _output.bytes;
    CHECK(_output.length == 3 * sizeof(Header) && replies[0].command == htonl(4));
    CHECK(replies[0].flags == htonl((uint32_t)-104) && replies[1].flags == replies[0].flags);
    CHECK(replies[1].sequence == htonl(12) && !replies[2].flags && !_allocated);
    [self finish:_pending.lastObject status:0 count:0];
    [self finish:_pending.firstObject status:0 count:0];
    CHECK(!_pending.count);
    _output.length = 0;

    // A rejected ISO OUT frame must not shift the next request's boundary.
    out.packets = htonl(1);
    [self receive:&out length:sizeof(out)];
    [self receive:"data" length:4];
    IsoPacket packet = {.length = htonl(4)};
    [self receive:&packet length:sizeof(packet)];
    Header badControl = {.command = htonl(1), .direction = htonl(1), .length = htonl(1)};
    [self receive:&badControl length:sizeof(badControl)];
    CHECK(_output.length == 112 && !_input.length && !_pending.count);
    const uint32_t *words = _output.bytes;
    CHECK(words[5] == htonl((uint32_t)-95) && words[8] == htonl(1) && words[9] == htonl(1));
    CHECK(words[15] == words[5] && words[21] == htonl((uint32_t)-22));
    _output.length = 0;
    out.packets = 0;
    out.direction = htonl(1);
    out.flags = htonl(ShortNotOK);
    [self receive:&out length:sizeof(out)];
    [self finish:_pending.firstObject status:0 count:2];
    CHECK(_output.length == 50 && ((const Header *)_output.bytes)->flags == htonl((uint32_t)-121));
    _output.length = 0;
    [self receive:&out length:sizeof(out)];
    [self finish:_pending.firstObject status:0 count:5];
    CHECK(_output.length == 48 && ((const Header *)_output.bytes)->flags == htonl((uint32_t)-75));
    out.length = htonl(MaxTransfer);
    CHECK(validSubmit(out));
    out.length = htonl(MaxTransfer + 1);
    CHECK(!validSubmit(out));
    out.length = 0;
    out.packets = htonl(MaxIsoPackets + 1);
    CHECK(!validSubmit(out));
    out.packets = 0;
    out.endpoint = htonl(16);
    CHECK(!validSubmit(out));
    out.endpoint = 0;
    out.direction = htonl(2);
    CHECK(!validSubmit(out));
    CHECK(!_allocated && !_pending.count && !_input.length);

    _output.length = 0;
    Header queued = {.command = htonl(1), .endpoint = htonl(1)};
    for (uint32_t i = 1; i <= MaxPending + 1; i++) {
        queued.sequence = htonl(i);
        [self receive:&queued length:sizeof(queued)];
    }
    CHECK(_pending.count == MaxPending && _output.length == sizeof(Header));
    CHECK(((const Header *)_output.bytes)->flags == htonl((uint32_t)-12));
    while (_pending.count) [self finish:_pending.firstObject status:0 count:0];
    CHECK(_output.length == (MaxPending + 1) * sizeof(Header));
    puts("USB/IP host selftest passed");
    return 0;
}
#undef CHECK
@end

int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc == 2 && !strcmp(argv[1], "list")) return listDevices();
        if (argc == 2 && !strcmp(argv[1], "selftest")) return [[TestSession new] selftest];
        if (argc == 3 && !strcmp(argv[1], "attach")) return attach(argv[2], NULL);
        if (argc == 5 && !strcmp(argv[1], "attach") && !strcmp(argv[3], "--socket"))
            return attach(argv[2], argv[4]);
        fprintf(stderr, "Usage: host list | host attach ID [--socket PATH] | host selftest\n");
        return 2;
    }
}
