// All templates use a minimal BusyBox inittab. Alpine already ships /sbin/init,
// while Ubuntu and Debian need the binary from the pinned BusyBox image.
export const machineSystems = [
  {
    id: 'alpine', name: 'Alpine Linux', version: '3.22', packages: 'apk',
    image: 'localhost/container-machines/alpine:3.22-sudo-v2', source: 'alpine:3.22', bundledInit: true,
    digest: '9db2934886712d877c932e07249c75a59e6ca27adfbccc05261987a17bef2d63',
  },
  {
    id: 'ubuntu', name: 'Ubuntu', version: '24.04 LTS', packages: 'apt',
    image: 'localhost/container-machines/ubuntu:24.04-sudo-v2', source: 'ubuntu:24.04', bundledInit: false,
    digest: '2cdbdced2e493da98397988c0b9d4da21e8d4e4294a9bda51ee17d2df95e246a',
  },
  {
    id: 'debian', name: 'Debian', version: '13', packages: 'apt',
    image: 'localhost/container-machines/debian:13-sudo-v2', source: 'debian:13', bundledInit: false,
    digest: '44d3090379a2b9c3035efbb6c4176fcd8f10c4ee8cb929b545126f6dc320b02f',
  },
] as const

type System = typeof machineSystems[number]

// Templates include the selected package sources. Never reuse another source's image.
export function templateImage(system: System, mirrorId = 'default') {
  return mirrorId === 'default' ? system.image : `${system.image}-${mirrorId}`
}

export function systemForImage(reference?: string) {
  return machineSystems.find(system => reference === system.image || reference?.startsWith(`${system.image}-`)
    || reference === system.image.replace('-sudo-v2', '-init-v1')
    || (system.bundledInit && systemReferences(system).some(name => name === reference)))
}

export const machineNamePattern = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,55}[a-zA-Z0-9]$/

export const initProvider = {
  source: 'busybox:1.37.0-musl',
  digest: '47e8a8e752c64dd4f9135800f970f5a666ad53e2d3fea8e2fba8eea4ebe6fb1a',
}

export function systemReferences(input: { source: string; digest: string }) {
  const reference = `docker.io/library/${input.source}`
  return [reference, `${reference.split(':')[0]}@sha256:${input.digest}`] as const
}
