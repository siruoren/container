import assert from 'node:assert/strict'
import test from 'node:test'
import { offlineStatus } from '../control.mjs'

test('system status returns explicit offline states with exit code 1', () => {
  for (const status of ['unregistered', 'not running']) {
    const error = { code: 1, stdout: JSON.stringify({ status }) + '\n' }
    assert.deepEqual(offlineStatus(error), { status })
  }
})

test('unexpected output or exit codes keep the original CLI error', () => {
  for (const [code, stdout] of [[1, ''], [1, 'invalid'], [1, '{"status":"running"}'], [2, '{"status":"unregistered"}']]) {
    const error = Object.assign(new Error('CLI failure'), { code, stdout })
    assert.throws(() => offlineStatus(error), thrown => thrown === error)
  }
})
