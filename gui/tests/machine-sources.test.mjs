// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { sourceScript } from '../machineSources.mjs'

const systems = {
  alpine: {
    version: '3.22.8', path: 'apk/repositories', main: 'https://dl-cdn.alpinelinux.org/alpine',
  },
  ubuntu: {
    version: '24.04', suite: 'noble', path: 'apt/sources.list.d/ubuntu.sources',
    main: 'http://archive.ubuntu.com/ubuntu', security: 'http://security.ubuntu.com/ubuntu',
  },
  debian: {
    version: '13', suite: 'trixie', path: 'apt/sources.list.d/debian.sources',
    main: 'http://deb.debian.org/debian', security: 'http://deb.debian.org/debian-security',
  },
}

function stock(id) {
  const { main, security, suite } = systems[id]
  if (!suite) return `# ${main}\n${main}/v3.22/main\n\n${main}/v3.22/community\n`
  const ubuntu = id === 'ubuntu'
  const stanza = (url, suites) => `Types: deb
# http://snapshot.debian.org/archive/debian/20261218T000000Z
URIs: ${url}${ubuntu ? '/' : ''}
Suites: ${suites}
Components: main${ubuntu ? ' universe restricted multiverse' : ''}
Signed-By: /usr/share/keyrings/${id}-archive-keyring.${ubuntu ? 'gpg' : 'pgp'}
`
  return stanza(main, `${suite} ${suite}-updates${ubuntu ? ` ${suite}-backports` : ''}`) + '\n' + stanza(security, `${suite}-security`)
}

// Use the guest shell verbatim with /etc redirected into a private directory. Only
// the package manager is simulated, including the exact candidate it would read.
function guest(t, id) {
  const root = mkdtempSync(process.platform === 'darwin' ? '/private/tmp/sources-' : '/tmp/sources-')
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const { version, suite, path } = systems[id]
  const file = join(root, 'etc', path)
  const dir = join(file, '..')
  const release = join(root, 'etc/os-release')
  const log = join(root, 'updates')
  const ca = join(root, 'etc/ssl/certs/ca-certificates.crt')
  const original = stock(id)
  mkdirSync(dir, { recursive: true })
  mkdirSync(join(ca, '..'), { recursive: true })
  writeFileSync(ca, 'system CA bundle')
  writeFileSync(release, `ID=${id}\nVERSION_ID="${version}"\n${suite ? `VERSION_CODENAME=${suite}\n` : ''}`)
  writeFileSync(file, original)
  writeFileSync(join(root, suite ? 'apt-get' : 'apk'), `#!/bin/sh
set -eu
if [ "$1" = install ]; then
  [ "$8" = -o ]
  case "$9" in Acquire::https::CaInfo=*) test -s "\${9#*=}" ;; *) exit 1 ;; esac
  [ "\${10} \${11} \${12}" = '-y --no-install-recommends ca-certificates' ]
  [ ! -f install-fail ]
  printf 'installed' > "$CA"
  exit 0
fi
if [ "$#" -gt 9 ]; then
  [ "\${10}" = -o ]
  case "\${11}" in Acquire::https::CaInfo=*) test -s "\${11#*=}" ;; *) exit 1 ;; esac
fi
[ "$1" = update ]
if [ "$#" -le 3 ] && [ "\${2:-}" != --repositories-file ]; then
  [ "$*" = 'update' ] || [ "$*" = 'update -o APT::Update::Error-Mode=any' ]
  next=$LIVE
elif [ "$2" = --repositories-file ]; then
  [ "$#" = 3 ]
  next=$3
else
  [ "$2 $3 $4 $5 $6 $8 $9" = '-o APT::Update::Error-Mode=any -o APT::Get::List-Cleanup=0 -o -o Dir::Etc::sourceparts=-' ]
  case "$7" in Dir::Etc::sourcelist=*.sources) next=\${7#*=} ;; *) exit 1 ;; esac
fi
cp "$next" candidate
printf 'update\\n' >> updates
printf 'sensitive package manager output\\n' >&2
if [ -f concurrent ]; then cp concurrent "$LIVE"; fi
[ ! -f fail ]
`, { mode: 0o700 })
  function run(mode, args, code, input = '') {
    let script = sourceScript(id, mode).replaceAll('/etc/', `${root}/etc/`)
    // Only the first HTTPS update without a system CA bundle may consume stdin.
    if (mode === 'apply' && !code && !input) {
      input = 'leave unread\n'
      script = `(${script}\n)\nIFS= read -r rest\n[ "$rest" = 'leave unread' ]`
    }
    const result = spawnSync('/bin/sh', ['-ec', script, 'sh', ...args], {
      encoding: 'utf8', input, cwd: root, env: { PATH: `${root}:/usr/bin:/bin`, LIVE: file, CA: ca },
    })
    assert.equal(result.status, code, result.stderr)
    assert.equal(result.stderr, '')
    if (mode !== 'inspect' || code) assert.equal(result.stdout, '')
    else return JSON.parse(result.stdout)
  }
  const read = path => readFileSync(path, 'utf8')
  return {
    file, dir, root, release, original, ca,
    live: () => read(file), candidate: () => read(join(root, 'candidate')),
    updates: () => readdirSync(root).includes('updates') ? read(log).trim().split('\n').length : 0,
    inspect: (allowed = [], code = 0) => run('inspect', allowed, code),
    apply: (url = 'default', security = '', code = 0, input) => run('apply', [url, security], code, input),
    refresh: (code = 0) => run('refresh', [], code),
  }
}

const first = 'https://mirror.example.org/pub/archive'
const second = 'http://other.example.org/repo'
for (const [id, { main, security }] of Object.entries(systems)) {
  const targetSecurity = security ? 'http://security.example.org/repo-security' : ''
  test(`${id} inspects without writes, refreshes unchanged defaults and restores the first copy`, t => {
    const g = guest(t, id)
    const before = readdirSync(g.dir)
    assert.deepEqual(g.inspect(), { url: main, hasBackup: false })
    assert.deepEqual(readdirSync(g.dir), before)
    assert.equal(g.updates(), 0)
    g.apply()
    assert.equal(g.updates(), 1)
    assert.deepEqual(readdirSync(g.dir), before)
    g.apply(first, targetSecurity)
    const expected = security
      ? g.original.replace(main, first).replace(security, targetSecurity)
      : g.original.replaceAll(`\n${main}`, `\n${first}`)
    assert.equal(g.live(), expected)
    assert.equal(g.candidate(), expected)
    assert.deepEqual(g.inspect([second]), { url: null, hasBackup: true })
    assert.deepEqual(g.inspect([second, first]), { url: first, hasBackup: true })
    g.apply(second, security ?? '')
    assert.deepEqual(g.inspect([second]), { url: second, hasBackup: true })
    g.apply()
    assert.equal(g.live(), g.original)
    assert.equal(g.candidate(), g.original)
    assert.equal(g.updates(), 4)
    assert.deepEqual(g.inspect(), { url: main, hasBackup: false })
    assert.deepEqual(readdirSync(g.dir), before)
  })

  test(`${id} preserves live sources and backups on first switch, later switch and restore failure`, t => {
    const g = guest(t, id)
    const fail = join(g.root, 'fail')
    const initial = readdirSync(g.dir)
    writeFileSync(fail, '')
    g.apply(first, targetSecurity, 45)
    assert.equal(g.live(), g.original)
    assert.deepEqual(readdirSync(g.dir), initial)
    rmSync(fail)
    g.apply(first, targetSecurity)
    const active = g.live()
    const files = readdirSync(g.dir)
    writeFileSync(fail, '')
    g.apply(second, targetSecurity, 45)
    g.apply('default', '', 45)
    assert.equal(g.updates(), 4)
    assert.deepEqual(readdirSync(g.dir), files)
    assert.equal(g.live(), active)
    assert.deepEqual(g.inspect([first]), { url: first, hasBackup: true })
    rmSync(fail)
    g.apply()
    assert.equal(g.live(), g.original)
  })

  test(`${id} rejects credential-bearing or manually edited sources without disclosing them`, t => {
    const g = guest(t, id)
    const secret = 'https://user:password@private.example.org/repo'
    const custom = g.original.replaceAll(security ?? main, secret)
    writeFileSync(g.file, custom)
    assert.deepEqual(g.inspect([secret, main]), { url: null, hasBackup: false })
    g.apply(first, targetSecurity, 42)
    g.apply('default', '', 42)
    assert.equal(g.updates(), 0)
    assert.equal(g.live(), custom)
    writeFileSync(g.file, g.original)
    g.apply(first, targetSecurity)
    const edited = `${g.live()}# local edit\n`
    writeFileSync(g.file, edited)
    assert.equal(g.inspect([first]).url, null)
    g.apply('default', '', 42)
    assert.equal(g.updates(), 1)
    assert.equal(g.live(), edited)
  })

  test(`${id} refreshes existing indexes without changing any source files`, t => {
    const g = guest(t, id)
    const before = readdirSync(g.dir)
    g.refresh()
    writeFileSync(join(g.root, 'fail'), '')
    g.refresh(45)
    assert.equal(g.updates(), 2)
    assert.deepEqual(readdirSync(g.dir), before)
    assert.equal(g.live(), g.original)
  })

  test(`${id} checks OS identity, version, paths and arguments before updating`, t => {
    const g = guest(t, id)
    g.apply('https://user:password@mirror.example.org', targetSecurity, 43)
    g.apply('https://mirror.example.org\nextra', targetSecurity, 43)
    g.apply(first, security ? '' : first, 43)
    g.apply('default', first, 43)
    const release = readFileSync(g.release, 'utf8')
    for (const invalid of [release.replace(`ID=${id}`, 'ID=other'), release.replace('VERSION_ID="', 'VERSION_ID="0')]) {
      writeFileSync(g.release, invalid)
      g.inspect([], 40)
      g.apply(first, targetSecurity, 40)
    }
    writeFileSync(g.release, release)
    rmSync(g.file)
    symlinkSync(g.release, g.file)
    g.apply(first, targetSecurity, 41)
    assert.equal(g.updates(), 0)
    assert.equal(g.live(), release)
  })
}

test('DEB822 dispatches by suite regardless of stanza order and rejects unknown or unsigned entries', t => {
  const g = guest(t, 'debian')
  const { main, security } = systems.debian
  for (const bad of [g.original.replace('trixie-updates', 'testing'), g.original.replace('Signed-By:', 'Foo:'),
    g.original.replace(main, `${main} ${second}`), g.original + '\nTypes: deb\nURIs: https://other.example.org\n']) {
    writeFileSync(g.file, bad)
    assert.equal(g.inspect().url, null)
    g.apply(first, security, 42)
    assert.equal(g.live(), bad)
  }
  const reversed = g.original.trimEnd().split('\n\n').reverse().join('\n\n') + '\n'
  writeFileSync(g.file, reversed)
  g.apply(first, second)
  assert.equal(g.live(), reversed.replace(security, second).replace(main, first))
  assert.equal(g.updates(), 1)
})

test('a minimal APT guest requires temporary public roots and a successful CA installation for HTTPS', t => {
  const g = guest(t, 'ubuntu')
  rmSync(g.ca)
  const initial = readdirSync(g.dir)
  const roots = '-----BEGIN CERTIFICATE-----\ntest\n-----END CERTIFICATE-----\n'
  g.apply()
  g.apply(first, second, 45)
  assert.equal(g.updates(), 1)
  const fail = join(g.root, 'install-fail')
  writeFileSync(fail, '')
  g.apply(first, second, 45, roots)
  assert.equal(g.live(), g.original)
  assert.deepEqual(readdirSync(g.dir), initial)
  rmSync(fail)
  g.apply(first, second, 0, roots)
  assert.equal(readFileSync(g.ca, 'utf8'), 'installed')
  assert.deepEqual(g.inspect([first]), { url: first, hasBackup: true })
  assert.ok(!readdirSync(g.dir).some(file => file.startsWith('.container-sources.')))
})

test('no restoration is offered or attempted with a corrupt backup', t => {
  const g = guest(t, 'debian')
  g.apply(first, second)
  const active = g.live()
  const backup = readdirSync(g.dir).find(file => file.endsWith('.container-original'))
  writeFileSync(join(g.dir, backup), 'not a valid source\n')
  g.inspect([], 44)
  g.apply('default', '', 44)
  assert.equal(g.live(), active)
  assert.equal(g.updates(), 1)
})

test('a concurrent edit during refresh is never overwritten', t => {
  const g = guest(t, 'alpine')
  writeFileSync(join(g.root, 'concurrent'), 'edited while updating\n')
  g.apply(first, '', 42)
  assert.equal(g.live(), 'edited while updating\n')
  assert.deepEqual(readdirSync(g.dir), ['repositories'])
})

test('only fixed system and action names can select a script', () => {
  for (const id of ['custom', '__proto__', 'constructor', 'alpine\nexit']) assert.throws(() => sourceScript(id, 'apply'))
  assert.throws(() => sourceScript('debian', 'other'))
})
