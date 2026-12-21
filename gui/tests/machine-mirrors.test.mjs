// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import test from 'node:test'
import { mirrorOptions, resolveMirror } from '../machineMirrors.ts'
import { machineSystems } from '../machineSystems.ts'

test('preserves the original protocols and security archives for default sources', () => {
  assert.equal(resolveMirror('alpine', 'default').url, 'https://dl-cdn.alpinelinux.org/alpine')
  assert.equal(resolveMirror('ubuntu', 'default').url, 'http://archive.ubuntu.com/ubuntu')
  assert.equal(resolveMirror('ubuntu', 'default').security, 'http://security.ubuntu.com/ubuntu')
  assert.equal(resolveMirror('debian', 'default').url, 'http://deb.debian.org/debian')
  assert.equal(resolveMirror('debian', 'default').security, 'http://deb.debian.org/debian-security')
})

test('uses HTTPS for mainland mirrors and keeps Ubuntu security on its official archive', () => {
  for (const id of ['cernet', 'ustc']) {
    const root = `https://mirrors.${id}.edu.cn`
    assert.equal(resolveMirror('alpine', id).url, `${root}/alpine`)
    assert.equal(resolveMirror('ubuntu', id).url, `${root}/ubuntu`)
    assert.equal(resolveMirror('ubuntu', id).security, 'https://security.ubuntu.com/ubuntu')
    assert.equal(resolveMirror('debian', id).url, `${root}/debian`)
    assert.equal(resolveMirror('debian', id).security, `${root}/debian-security`)
  }
})

test('region only changes recommendations and ordering, with an official fallback', () => {
  for (const { id } of machineSystems) {
    const catalog = mirrorOptions(id)
    const ids = catalog.map(option => option.id).sort()
    assert.equal(new Set(ids).size, ids.length)
    for (const [region, recommendations] of [
      [undefined, ['default']], ['', ['default']], ['ZZ', ['default']], ['cn', ['cernet', 'ustc']],
      [' CN ', ['cernet', 'ustc']], ['JP', ['jp']], ['US', ['us']], ['DE', ['de']], ['AU', ['au']],
    ]) {
      const options = mirrorOptions(id, region)
      assert.deepEqual(options.map(option => option.id).sort(), ids)
      assert.deepEqual(options.filter(option => option.recommended).map(option => option.id), recommendations)
      assert.equal(options[0].recommended, true)
      for (const option of options) {
        assert.deepEqual(option, { ...resolveMirror(id, option.id), recommended: recommendations.includes(option.id) })
      }
    }
  }
})

test('only the original APT sources use HTTP, including for security updates', () => {
  for (const { id } of machineSystems) {
    for (const option of mirrorOptions(id)) {
      assert.ok(option.name.trim())
      const url = new URL(option.url)
      assert.equal(url.protocol, option.id === 'default' && id !== 'alpine' ? 'http:' : 'https:')
      if (id === 'alpine') {
        assert.ok(url.pathname.endsWith('/alpine'))
        assert.equal(option.security, '')
      } else if (id === 'ubuntu') {
        assert.match(url.pathname, /\/ubuntu(\/archive)?$/)
        assert.equal(option.security, `${url.protocol}//security.ubuntu.com/ubuntu`)
      } else {
        assert.ok(url.pathname.endsWith('/debian'))
        const mainland = ['cernet', 'ustc'].includes(option.id)
        const security = mainland ? `${option.url}-security` : `${url.protocol}//deb.debian.org/debian-security`
        assert.equal(option.security, security)
      }
    }
  }
})

test('falls back per distribution when a regional archive only serves APT', () => {
  assert.equal(mirrorOptions('ubuntu', 'GB')[0].id, 'gb')
  assert.equal(mirrorOptions('alpine', 'GB')[0].id, 'default')
  assert.throws(() => resolveMirror('alpine', 'gb'), /软件源/)
})

test('resolves only exact system and mirror IDs from the fixed catalog', () => {
  for (const bad of [null, undefined, 1, '', 'Default', 'default ', 'cernet\n', 'constructor', '__proto__',
    'https://example.org/ubuntu', ['default'], { id: 'default' }]) {
    assert.throws(() => resolveMirror('ubuntu', bad), /软件源/)
  }
  for (const bad of ['custom', 'Ubuntu', 'ubuntu ', 'constructor', '__proto__', ['ubuntu'], null]) {
    assert.throws(() => resolveMirror(bad, 'default'), /系统/)
  }
  const option = mirrorOptions('debian', 'CN')[0]
  option.url = 'http://example.org/debian'
  assert.equal(resolveMirror('debian', option.id).url, 'https://mirrors.cernet.edu.cn/debian')
})
