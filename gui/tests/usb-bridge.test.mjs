// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { Duplex } from 'node:stream'
import { setTimeout as wait } from 'node:timers/promises'
import { checkSelection, startRelay, updateUsb, usbRunArguments, usbStatus } from '../usb.mjs'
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

// A synthetic vendor-specific USB 2.0 device for an opt-in Linux VHCI test.
// The device has one configuration and no data endpoints. No physical capture.
class TestDevice extends Duplex {
  bytes = Buffer.alloc(0)
  configured = false
  _read() {}
  _write(chunk, _, done) {
    this.bytes = Buffer.concat([this.bytes, chunk])
    while (this.bytes.length >= 48) {
      const header = this.bytes
      const length = header.readUInt32BE(24)
      const frame = 48 + (header.readUInt32BE(12) ? 0 : length)
      if (this.bytes.length < frame) break
      this.bytes = header.subarray(frame)
      const response = Buffer.alloc(48)
      response.writeUInt32BE(3, 0)
      response.writeUInt32BE(header.readUInt32BE(4), 4)
      const request = header[41]
      const descriptor = header[43]
      let data = Buffer.alloc(0)
      if (request === 6 && descriptor === 1) {
        data = Buffer.from([18, 1, 0, 2, 0, 0, 0, 64, 0xfe, 0xca, 0x01, 0x40, 0, 1, 0, 0, 0, 1])
      } else if (request === 6 && descriptor === 2) {
        data = Buffer.from([9, 2, 18, 0, 1, 1, 0, 128, 50, 9, 4, 0, 0, 0, 255, 0, 0, 0])
      } else if (request === 9) this.configured = true
      else if (request !== 5) response.writeInt32BE(-32, 20)
      data = data.subarray(0, length)
      response.writeUInt32BE(data.length, 24)
      this.push(Buffer.concat([response, data]))
    }
    done()
  }
}

test('a real VHCI guest enumerates the fixture via exec and releases it on detach', {
  skip: !process.env.TEST_USB_CONTAINER,
  timeout: 30_000,
}, async () => {
  const container = process.env.TEST_USB_CONTAINER
  const socket = new TestDevice()
  const device = { id: selection.id, name: 'Synthetic USB', vendorId: 'cafe', productId: '4001', speed: 3 }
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
