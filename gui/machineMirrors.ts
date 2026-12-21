// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0

type MirrorOption = {
  id: string
  name: string
  recommended: boolean
  url: string
  security: string
}

type Site = {
  id: string
  name: string
  region?: string
  alpine?: string
  ubuntu: string
  debian?: string
  debianSecurity?: string
}

function archives(host: string) {
  return { alpine: `${host}/alpine`, ubuntu: `${host}/ubuntu`, debian: `${host}/debian` }
}

// Only these archive roots may reach the guest. Region affects suggestions only.
const sites: Site[] = [
  {
    id: 'default', name: '发行版官方源',
    alpine: 'dl-cdn.alpinelinux.org/alpine', ubuntu: 'archive.ubuntu.com/ubuntu', debian: 'deb.debian.org/debian',
  },
  {
    id: 'cernet', region: 'CN', name: '中国教育网 CERNET',
    ...archives('mirrors.cernet.edu.cn'), debianSecurity: 'mirrors.cernet.edu.cn/debian-security',
  },
  {
    id: 'ustc', region: 'CN', name: '中国科学技术大学 USTC',
    ...archives('mirrors.ustc.edu.cn'), debianSecurity: 'mirrors.ustc.edu.cn/debian-security',
  },
  { id: 'hk', region: 'HK', name: '中国香港', ubuntu: 'hk.archive.ubuntu.com/ubuntu' },
  { id: 'tw', region: 'TW', name: '中国台湾 TWDS', ...archives('mirror.twds.com.tw') },
  {
    id: 'jp', region: 'JP', name: '日本山形大学',
    alpine: 'ftp.yz.yamagata-u.ac.jp/pub/linux/alpine', ubuntu: 'linux.yz.yamagata-u.ac.jp/ubuntu', debian: 'ftp.yz.yamagata-u.ac.jp/debian',
  },
  { id: 'kr', region: 'KR', name: '韩国', ubuntu: 'mirror.kakao.com/ubuntu', debian: 'ftp.kaist.ac.kr/debian' },
  {
    id: 'sg', region: 'SG', name: '新加坡',
    alpine: 'mirror.freedif.org/alpine', ubuntu: 'mirror.freedif.org/ubuntu', debian: 'mirror.djvg.sg/debian',
  },
  { id: 'us', region: 'US', name: '美国加州大学伯克利分校', ...archives('mirrors.ocf.berkeley.edu') },
  { id: 'ca', region: 'CA', name: '加拿大滑铁卢大学', ...archives('mirror.csclub.uwaterloo.ca') },
  { id: 'de', region: 'DE', name: '德国亚琛工业大学', ...archives('ftp.halifax.rwth-aachen.de') },
  { id: 'gb', region: 'GB', name: '英国', ubuntu: 'gb.archive.ubuntu.com/ubuntu', debian: 'mirror.ox.ac.uk/debian' },
  {
    id: 'fr', region: 'FR', name: '法国 IRCAM',
    alpine: 'mirrors.ircam.fr/pub/alpine', ubuntu: 'mirrors.ircam.fr/pub/ubuntu/archive', debian: 'mirrors.ircam.fr/pub/debian',
  },
  {
    id: 'au', region: 'AU', name: '澳大利亚 AARNet',
    alpine: 'mirror.aarnet.edu.au/pub/alpine', ubuntu: 'mirror.aarnet.edu.au/pub/ubuntu/archive', debian: 'mirror.aarnet.edu.au/debian',
  },
]

export function mirrorOptions(systemId: string, region?: string): MirrorOption[] {
  if (systemId !== 'alpine' && systemId !== 'ubuntu' && systemId !== 'debian') {
    throw new Error('该系统不支持切换软件源')
  }
  const country = region?.trim().toUpperCase()
  const available = sites.filter(site => site[systemId])
  const hasLocalMirror = Boolean(country) && available.some(site => site.region === country)

  return available.map(site => {
    // Keep the original APT defaults. Other APT sources need a CA bundle for
    // their first update. Alpine 3.22 apk-tools already depends on one.
    const protocol = site.id === 'default' && systemId !== 'alpine' ? 'http' : 'https'
    // Ubuntu recommends keeping its security pocket independent of mirror lag.
    const security = systemId === 'ubuntu' ? 'security.ubuntu.com/ubuntu'
      : systemId === 'debian' ? site.debianSecurity ?? 'deb.debian.org/debian-security' : ''
    return {
      id: site.id,
      name: site.name,
      recommended: hasLocalMirror ? site.region === country : site.id === 'default',
      url: `${protocol}://${site[systemId]}`,
      security: security ? `${protocol}://${security}` : '',
    }
  }).sort((a, b) => Number(b.recommended) - Number(a.recommended))
}

export function resolveMirror(systemId: string, id: string): MirrorOption {
  const mirror = mirrorOptions(systemId).find(option => option.id === id)
  if (!mirror) throw new Error('无效的软件源，请选择列表中的软件源')
  return mirror
}
