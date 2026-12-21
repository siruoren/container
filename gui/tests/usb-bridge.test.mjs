// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { strict as assert } from 'node:assert'
import { execFile } from 'node:child_process'
import { test } from 'node:test'
import { Duplex } from 'node:stream'
import { setTimeout as wait } from 'node:timers/promises'
import { promisify } from 'node:util'
import { checkSelection, machineRelay, startRelay, updateUsb, usbRunArguments, usbStatus } from '../usb.mjs'
import { runningMachine } from '../machines.mjs'
import { runCLI } from '../control.mjs'

const selection = { id: 'deadbeef', container: 'usb-test', confirmed: true }
test('USB selection requires explicit confirmation and one unambiguous local target', () => {
  checkSelection(selection)
  for (const patch of [{ confirmed: 1 }, { id: '12ab;exit' }, { id: 'a'.repeat(17) }, { container: '--help' }, { container: 'a/b' }]) {
    assert.throws(() => checkSelection({ ...selection, ...patch }))
  }
})
test('USB controls reject unrelated operations and unsupported platforms', async () => {
  await assert.rejects(updateUsb('anything', selection), /未知/)
  await assert.rejects(updateUsb('detach', selection), /未接入/)
  await assert.rejects(usbRunArguments('linux/arm64'), /amd64/)
})

// Synthetic USB 2.0 fixtures. The joystick has two unsigned absolute axes, no buttons or keys.
const joystick = { id: 'deadbeef02', name: 'Synthetic joystick', vendorId: 'cafe', productId: '4002', speed: 3, hid: true }
const joystickId = `${joystick.vendorId}:${joystick.productId}`
const reportDescriptor = Buffer.from([
  0x05, 0x01, 0x09, 0x04, 0xa1, 0x01, // Generic Desktop, Joystick, Application
  0x15, 0x00, 0x26, 0xff, 0x00,       // logical range 0..255
  0x75, 0x08, 0x95, 0x02,             // two 8-bit values
  0x09, 0x30, 0x09, 0x31, 0x81, 0x02, // X, Y, Input (Data, Variable, Absolute)
  0xc0,
])
const axes = Buffer.from([42, 165])
const hidConfig = Buffer.from([
  9, 2, 34, 0, 1, 1, 0, 128, 50,
  9, 4, 0, 0, 1, 3, 0, 0, 0,                             // non-boot HID interface
  9, 0x21, 0x11, 1, 0, 1, 0x22, reportDescriptor.length, 0, // HID 1.11
  7, 5, 0x81, 3, 8, 0, 4,                                 // interrupt IN, endpoint 1
])
const vendorConfig = Buffer.from([9, 2, 18, 0, 1, 1, 0, 128, 50, 9, 4, 0, 0, 0, 255, 0, 0, 0])

class TestDevice extends Duplex {
  bytes = Buffer.alloc(0)
  configured = false
  interrupts = new Map()
  report = null

  constructor({ vendorId, productId, hid = false }) {
    super()
    this.hid = hid
    this.descriptor = Buffer.from([18, 1, 0, 2, 0, 0, 0, 64, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1])
    this.descriptor.writeUInt16LE(parseInt(vendorId, 16), 8)
    this.descriptor.writeUInt16LE(parseInt(productId, 16), 10)
  }

  _read() {}
  _write(chunk, _, done) {
    this.bytes = Buffer.concat([this.bytes, chunk])
    while (this.bytes.length >= 48) {
      const header = this.bytes
      const command = header.readUInt32BE(0)
      const sequence = header.readUInt32BE(4)
      const input = header.readUInt32BE(12)
      const endpoint = header.readUInt32BE(16)
      const length = header.readUInt32BE(24)
      const frame = 48 + (command === 1 && !input ? length : 0)
      if (this.bytes.length < frame) break
      this.bytes = header.subarray(frame)
      if (command === 2) { // CMD_UNLINK targets a pending sequence, RET_UNLINK reports -ECONNRESET.
        this.reply(sequence, this.interrupts.delete(header.readUInt32BE(20)) ? -104 : 0, undefined, 4)
      } else if (endpoint === 1 && input && this.hid && this.configured) {
        this.interrupts.set(sequence, length)
        this.flushReport()
      } else {
        const data = endpoint === 0 && this.control(header[40], header[41], header[43])
        if (data) this.reply(sequence, 0, data.subarray(0, length))
        else this.reply(sequence, -32) // stall unsupported requests
      }
    }
    done()
  }

  control(type, request, descriptor) {
    if (type === 0x80 && request === 6 && descriptor === 1) return this.descriptor
    if (type === 0x80 && request === 6 && descriptor === 2) return this.hid ? hidConfig : vendorConfig
    if (type === 0 && request === 5) return Buffer.alloc(0) // SET_ADDRESS
    if (type === 0 && request === 9) {
      this.configured = true
      return Buffer.alloc(0)
    }
    if (!this.hid) return
    if (type === 0x81 && request === 6 && descriptor === 0x22) return reportDescriptor
    if (type === 0x21 && request === 10) return Buffer.alloc(0) // SET_IDLE
    if (type === 0xa1 && request === 1) return Buffer.alloc(2) // initial GET_REPORT
  }

  // The guest's reader-ready marker and interrupt URB travel on different exec streams.
  flushReport(report = this.report) {
    this.report = report
    if (!report || !this.interrupts.size) return
    const [sequence, length] = this.interrupts.entries().next().value
    this.interrupts.delete(sequence)
    this.reply(sequence, 0, report.subarray(0, length))
    this.report = null
  }

  reply(sequence, status, data = Buffer.alloc(0), command = 3) {
    const response = Buffer.alloc(48)
    response.writeUInt32BE(command, 0)
    response.writeUInt32BE(sequence, 4)
    response.writeInt32BE(status, 20)
    response.writeUInt32BE(data.length, 24)
    this.push(Buffer.concat([response, data]))
  }
}

test('a real VHCI guest enumerates the fixture via exec and releases it on detach', {
  skip: !process.env.TEST_USB_CONTAINER,
  timeout: 30_000,
}, async () => {
  const container = process.env.TEST_USB_CONTAINER
  const device = { id: selection.id, name: 'Synthetic USB', vendorId: 'cafe', productId: '4001', speed: 3 }
  const socket = new TestDevice(device)
  const target = { ...selection, container }
  const readVendors = () => runCLI(['exec', container, 'sh', '-c', 'cat /sys/bus/usb/devices/*/idVendor'])
  assert.doesNotMatch(await readVendors(), /cafe/)
  try {
    await startRelay(device, container, socket)
    for (let i = 0; i < 80 && !socket.configured; i++) await wait(100)
    assert.equal(socket.configured, true, 'Linux did not issue SET_CONFIGURATION')
    assert.match(await readVendors(), /cafe/)
    assert.ok((await usbStatus()).devices.some(d => d.id === target.id && d.container === container))
    await assert.rejects(updateUsb('detach', { ...target, container: 'another' }), /未接入/)
    await updateUsb('detach', target)
    for (let i = 0; i < 12 && (await readVendors()).includes('cafe'); i++) await wait(100)
    assert.doesNotMatch(await readVendors(), /cafe/)
  } finally { socket.destroy() }
})

// Follow only this USB device's interface -> HID device -> character devices.
// BusyBox in the USB-enabled Alpine guest supplies readlink, sed, timeout and dd.
const hidState = `
  for usb in /sys/bus/usb/devices/*-*; do
    [ -r "$usb/idVendor" ] || continue
    [ "$(cat "$usb/idVendor"):$(cat "$usb/idProduct")" = "${joystickId}" ] || continue
    echo "$usb"
    for interface in "$usb"/*:1.0; do
      [ -L "$interface/driver" ] && readlink -f "$interface/driver" || continue
      for hid in "$interface"/0003:${joystickId.toUpperCase()}.*; do
        [ -L "$hid/driver" ] && readlink -f "$hid/driver" || continue
        for node in "$hid"/hidraw/hidraw* "$hid"/input/input*/event*; do
          [ -r "$node/uevent" ] || continue
          dev="/dev/$(sed -n 's/^DEVNAME=//p' "$node/uevent")"
          [ -c "$dev" ] && echo "$dev"
        done
      done
    done
  done
  exit 0
`

async function inspectJoystick(container, ready = () => true) {
  for (let i = 0; ; i++) {
    const state = await runCLI(['exec', container, 'sh', '-c', hidState])
    if (ready(state) || i === 20) return state
    await wait(100)
  }
}

function checkReports(output) {
  assert.equal(output[0], 0x52, 'missing reader-ready marker R')
  assert.deepEqual(output.subarray(1, 3), axes, 'unexpected hidraw report')
  // amd64 Linux struct input_event has a 16-byte timestamp followed by type, code and value.
  const events = output.subarray(3)
  assert.equal(events.length, 3 * 24, 'expected two absolute axes and SYN_REPORT')
  const decoded = []
  for (let i = 16; i < events.length; i += 24) {
    decoded.push([events.readUInt16LE(i), events.readUInt16LE(i + 2), events.readInt32LE(i + 4)])
  }
  assert.deepEqual(decoded, [
    [3, 0, axes[0]], [3, 1, axes[1]], [0, 0, 0], // EV_ABS/ABS_X, EV_ABS/ABS_Y, EV_SYN/SYN_REPORT
  ])
}

test('synthetic HID handles fragmented enumeration, cancelled reads and either reader startup order', t => {
  const socket = new TestDevice(joystick)
  t.after(() => socket.destroy())
  function submit(sequence, length, setup) {
    const frame = Buffer.alloc(48)
    frame.writeUInt32BE(1, 0)
    frame.writeUInt32BE(sequence, 4)
    frame.writeUInt32BE(!setup || setup[0] & 0x80 ? 1 : 0, 12)
    frame.writeUInt32BE(setup ? 0 : 1, 16)
    frame.writeUInt32BE(length, 24)
    if (setup) {
      frame.set(setup, 40)
      frame.writeUInt16LE(length, 46)
    }
    return frame
  }
  function response(sequence, length, command = 3, status = 0) {
    const header = socket.read(48)
    assert.ok(header, `missing USB/IP response ${sequence}`)
    assert.equal(header.readUInt32BE(0), command)
    assert.equal(header.readUInt32BE(4), sequence)
    assert.equal(header.readInt32BE(20), status)
    assert.equal(header.readUInt32BE(24), length)
    if (length) return socket.read(length)
  }

  const device = submit(1, 64, [0x80, 6, 0, 1])
  socket.write(device.subarray(0, 47))
  assert.equal(socket.read(), null)
  socket.write(Buffer.concat([
    device.subarray(47), submit(2, 9, [0x80, 6, 0, 2]), submit(3, 34, [0x80, 6, 0, 2]),
    submit(4, 0, [0, 9, 1]), submit(5, 0, [0x21, 10]), submit(6, 255, [0x81, 6, 0, 0x22]),
    submit(7, 2, [0xa1, 1, 0, 1]), submit(8, 8),
  ]))
  assert.equal(response(1, 18).subarray(8, 12).toString('hex'), 'feca0240')
  const size = response(2, 9).readUInt16LE(2)
  const config = response(3, size)
  assert.equal(config[14], 3, 'HID interface class')
  assert.deepEqual([...config.subarray(29, 31)], [0x81, 3], 'interrupt IN endpoint')
  response(4, 0)
  response(5, 0)
  assert.deepEqual(response(6, config.readUInt16LE(25)), reportDescriptor)
  assert.deepEqual(response(7, 2), Buffer.alloc(2))
  assert.equal(socket.read(), null)

  const unlink = Buffer.alloc(48)
  unlink.writeUInt32BE(2, 0)
  unlink.writeUInt32BE(9, 4)
  unlink.writeUInt32BE(8, 20)
  socket.write(unlink)
  response(9, 0, 4, -104)
  socket.flushReport(axes)
  assert.equal(socket.read(), null)
  socket.write(submit(10, 8))
  assert.deepEqual(response(10, 2), axes)
  socket.write(submit(11, 8))
  assert.equal(socket.read(), null)
  socket.flushReport(axes)
  assert.deepEqual(response(11, 2), axes)
})

test('HID readout checks both the raw report and the decoded Linux input events', () => {
  const output = Buffer.alloc(3 + 3 * 24)
  output.set([0x52, 42, 165])
  output.set([3, 0, 0, 0, 42], 3 + 16)
  output.set([3, 0, 1, 0, 165], 3 + 24 + 16)
  checkReports(output)
  assert.throws(() => checkReports(output.subarray(0, -24)), assert.AssertionError)
  output[1] = 0
  assert.throws(() => checkReports(output), assert.AssertionError)
  output[1] = 42
  output[3 + 24 + 20] = 0
  assert.throws(() => checkReports(output), assert.AssertionError)
})

test('Linux VHCI binds the synthetic joystick and delivers one report through hidraw and evdev', {
  skip: !process.env.TEST_HID_CONTAINER,
  timeout: 45_000,
}, async () => checkJoystick(process.env.TEST_HID_CONTAINER))

test('VM USB helper stages a receiver, enumerates HID on the running instance and releases only its own session', {
  skip: !process.env.TEST_HID_MACHINE,
  timeout: 45_000,
}, async () => {
  const machine = process.env.TEST_HID_MACHINE
  const { containerId } = await runningMachine(machine)
  await checkJoystick(containerId, machine)
})

async function checkJoystick(container, machine) {
  const target = { id: joystick.id, ...(machine ? { machine } : { container }), confirmed: true }
  checkSelection(target)
  assert.equal(await inspectJoystick(container), '', 'a device with this VID:PID is already present')
  const socket = new TestDevice(joystick)
  try {
    if (machine) {
      await machineRelay(joystick, machine, async () => socket)
      assert.ok((await usbStatus()).devices.some(row => row.id === joystick.id && row.machine === machine && !row.container))
      await assert.rejects(updateUsb('detach', { id: joystick.id, container: machine, confirmed: true }), /未接入/)
    } else await startRelay(joystick, container, socket)
    assert.ok(socket.configured, 'missing SET_CONFIGURATION')
    const state = await inspectJoystick(container, s => s.includes('/dev/hidraw') && s.includes('/dev/input/event'))
    const [usb, usbDriver, hidDriver, raw, event, ...extra] = state.split('\n')
    assert.ok(usb, `missing USB device ${joystickId}`)
    assert.equal(usbDriver, '/sys/bus/usb/drivers/usbhid', state)
    assert.equal(hidDriver, '/sys/bus/hid/drivers/hid-generic', state)
    assert.match(raw, /^\/dev\/hidraw\d+$/, state)
    assert.match(event, /^\/dev\/input\/event\d+$/, state)
    assert.deepEqual(extra, [], `ambiguous HID device or nodes\n${state}`)

    // Open both readers before signalling readiness. Keep stdout binary and do not allocate a TTY.
    const read = promisify(execFile)(process.env.CONTAINER_CLI || 'container', ['exec', container, 'sh', '-ec', `
      exec 3<"$1" 4<"$2"
      printf R
      timeout 5 dd bs=8 count=1 <&3 2>/dev/null
      timeout 5 dd bs=72 count=1 <&4 2>/dev/null
    `, 'sh', raw, event], { encoding: 'buffer', timeout: 12_000, killSignal: 'SIGKILL' })
    read.child.stdout.once('data', () => socket.flushReport(axes))
    checkReports((await read).stdout)

    await updateUsb('detach', target)
    assert.equal(await inspectJoystick(container, s => !s), '', 'joystick still present after detach')
  } finally { socket.destroy() }
}
