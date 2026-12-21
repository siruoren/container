// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0
import { spawn } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { once } from 'node:events'
import { isIPv6 } from 'node:net'

// A Docker publication on 127.0.0.1 or ::1 is unreachable via the VM's NIC.
// Use dind's own TCP/UDP proxy. Install the source restriction *before* it
// listens, and remove it only after the proxy exits. No host firewall changes.
// stdin is a lease so an abandoned exec also cleans up on EOF or timeout.
const relay = `
set -eu
firewall=$1 guest=$2 source=$3 proto=$4 listen=$5 target=$6 port=$7
rule() {
  "$firewall" -w 2 "$1" INPUT -d "$guest" ! -s "$source" -p "$proto" --dport "$listen" \
    -m comment --comment "container-ports-$$" -j DROP
}
cleanup() {
  if [ -n "$pid" ]; then
    kill "$pid" 2>/dev/null || :
    wait "$pid" || :
  fi
  rule -D
}
# Never restrict a service that already owns this VM address and port.
used=$(netstat -lnut)
if printf '%s\\n' "$used" | awk -v proto="$proto" -v ip="$guest" -v port="$listen" '
  $1 == proto && ($4 == ip ":" port || $4 == "0.0.0.0:" port || $4 == ":::" port) { used=1 }
  END { exit !used }'; then
  printf 'Guest port %s/%s already in use\\n' "$listen" "$proto" >&2
  exit 1
fi
pid=
rule -I
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
# docker-proxy reports startup success (0) or failure (1 and a message) on fd 3.
docker-proxy -proto "$proto" -host-ip "$guest" -host-port "$listen" \
  -container-ip "$target" -container-port "$port" 3>&1 &
pid=$!
while read -r -t 12 tick; do kill -0 "$pid" 2>/dev/null || exit 1; done
`

// The route-selected address need not be the VM's default gateway. UDP
// connect selects the local address without sending any data.
async function sourceAddress(guest, port) {
  const socket = createSocket(isIPv6(guest) ? 'udp6' : 'udp4')
  try {
    socket.connect(port, guest)
    await once(socket, 'connect')
    return socket.address().address
  } finally {
    socket.close()
  }
}

export async function guestRelay({ cli, engine, guest, signal }, { protocol, port, target }, listen, failed) {
  const source = await sourceAddress(guest, listen)
  signal.throwIfAborted()
  const firewall = isIPv6(guest) ? 'ip6tables' : 'iptables'
  const child = spawn(cli, ['exec', '-i', engine, 'sh', '-c', relay, 'ports',
    firewall, guest, source, protocol, String(listen), target, String(port)])
  let stopping = false
  let output = ''
  let errors = ''
  let ready = false
  const heartbeat = setInterval(() => child.stdin.write('\n'), 3000)
  const done = new Promise(resolve => child.once('close', resolve))
  async function close() {
    stopping = true
    clearInterval(heartbeat)
    child.stdin.end()
    const timer = setTimeout(() => child.kill('SIGKILL'), 3000)
    await done
    clearTimeout(timer)
  }
  let abort, timeout
  try {
    await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      timeout = setTimeout(() => reject(new Error('Guest port relay timed out')), 5000)
      child.stdin.on('error', () => {}) // The CLI can exit while a heartbeat is queued.
      child.on('error', reject)
      child.stderr.on('data', data => { errors = (errors + data).slice(-1024) })
      child.stdout.on('data', data => {
        output = (output + data).slice(-1024)
        if (output.startsWith('0\n')) {
          ready = true
          resolve()
        } else if (output.startsWith('1\n')) {
          child.stdin.end()
        }
      })
      child.once('close', () => {
        clearInterval(heartbeat)
        if (stopping) return
        const message = errors.replace(/^Warning! Running debug build.*\n?/gm, '').trim() || output.slice(2).trim()
        const error = new Error(message || 'Guest port relay exited')
        if (ready) failed(error)
        else reject(error)
      })
    })
    return close
  } catch (error) {
    await close()
    throw error
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', abort)
  }
}
