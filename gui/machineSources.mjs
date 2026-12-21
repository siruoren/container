// Copyright The container authors
// SPDX-License-Identifier: Apache-2.0

const systems = {
  alpine: {
    version: '3[.]22([.][0-9]+)?', dir: '/etc/apk', name: 'repositories',
    main: 'https://dl-cdn.alpinelinux.org/alpine',
  },
  ubuntu: {
    version: '24[.]04', suite: 'noble', dir: '/etc/apt/sources.list.d', name: 'ubuntu.sources',
    main: 'http://archive.ubuntu.com/ubuntu', security: 'http://security.ubuntu.com/ubuntu',
  },
  debian: {
    version: '13', suite: 'trixie', dir: '/etc/apt/sources.list.d', name: 'debian.sources',
    main: 'http://deb.debian.org/debian', security: 'http://deb.debian.org/debian-security',
  },
}

// Parse only the layouts used by the pinned images. Reject mixed/custom configurations
// as a whole. Record the URL spans so comments, whitespace and other fields survive.
const apk = String.raw`
  /^[[:space:]]*(#|$)/ { next }
  {
    if (NF != 1 || !match($1, /\/v3[.]22\/(main|community)$/)) exit 42
    if (substr($1, RSTART) == "/v3.22/main") primary = 1
    remember(NR, "main", substr($1, 1, RSTART - 1))
  }`

const deb822 = String.raw`
  function stanza() {
    if (!fields) return
    if (!uri || !role || !signedBy || !types || !components) exit 42
    remember(uri, role, base)
    uri = fields = signedBy = types = components = 0
    role = ""
  }
  /^#/ { next }
  /^[[:space:]]*$/ { stanza(); next }
  {
    fields++
    field = tolower($1)
    if ($0 ~ /^[[:space:]]/) exit 42
    if (field == "uris:") {
      if (uri || NF != 2) exit 42
      uri = NR
      base = $2
      sub(/\/$/, "", base)
    } else if (field == "suites:") {
      if (role || NF < 2) exit 42
      if (NF == 2 && $2 == suite "-security") role = "security"
      else {
        role = "main"
        for (i = 2; i <= NF; i++) {
          if ($i == suite) primary = 1
          else if ($i != suite "-updates" && $i != suite "-backports") exit 42
        }
      }
    } else if (field == "signed-by:") {
      if (signedBy++ || NF != 2 || ($2 != key ".gpg" && $2 != key ".pgp")) exit 42
    } else if (field == "types:") {
      if (types++ || $2 != "deb" || (NF != 2 && !(NF == 3 && $3 == "deb-src"))) exit 42
    } else if (field == "components:") {
      if (components++ || NF < 2) exit 42
    } else if (field != "architectures:") exit 42
  }
  END { stanza() }`

const inspect = String.raw`
if [ "$hasBackup" = true ]; then parse "$backup" '' '' false >/dev/null || exit 44; fi
url=null
if unchanged && current=$(parse "$file" '' '' "$hasBackup"); then
  for allowed in "$official" "$@"; do
    if [ "$current" = "$allowed" ] && valid_url "$allowed"; then
      url="\"$allowed\""
      break
    fi
  done
fi
printf '{"url":%s,"hasBackup":%s}\n' "$url" "$hasBackup"
`

const apply = String.raw`
[ "$#" = 2 ] || exit 43
target=$1
if [ "$target" = default ] || [ -z "$suite" ]; then
  [ -z "$2" ] || exit 43
else
  valid_url "$2" || exit 43
fi
[ "$target" = default ] || valid_url "$target" || exit 43
umask 077
tmp=$(mktemp -d "$dir/.container-sources.XXXXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
next=$tmp/$name
cp -p "$file" "$tmp/before"
unchanged || exit 42
original=$tmp/before
invalid=42
if [ "$hasBackup" = true ]; then original=$backup; invalid=44; fi
cp -p "$original" "$next"
if [ "$target" = default ]; then
  parse "$original" '' '' false >/dev/null || exit "$invalid"
else
  parse "$original" "$target" "$2" false >"$next" || exit "$invalid"
fi

# Validate just the staged repositories. A failed fetch leaves the live configuration
# untouched. APT normally succeeds even when some indexes could not be downloaded.
if [ -z "$suite" ]; then
  update_indexes --repositories-file "$next"
else
  # Minimal APT guests have no CA store. The caller supplies public roots on stdin
  # for the initial HTTPS fetch only. Keep the distro keyring and TLS checks active.
  set -- -o APT::Get::List-Cleanup=0 \
    -o Dir::Etc::sourcelist="$next" -o Dir::Etc::sourceparts=-
  if [ ! -s /etc/ssl/certs/ca-certificates.crt ] && grep -Eiq '^uris:[[:space:]]+https://' "$next"; then
    cat > "$tmp/roots.pem"
    grep -q '^-----BEGIN CERTIFICATE-----' "$tmp/roots.pem" || exit 45
    chmod 711 "$tmp"
    chmod 644 "$tmp/roots.pem"
    set -- "$@" -o Acquire::https::CaInfo="$tmp/roots.pem"
  fi
  update_indexes "$@"
  if [ -f "$tmp/roots.pem" ]; then
    DEBIAN_FRONTEND=noninteractive apt-get install "$@" -y --no-install-recommends ca-certificates </dev/null >/dev/null 2>&1 || exit 45
    [ -s /etc/ssl/certs/ca-certificates.crt ] || exit 45
  fi
fi
cmp -s "$file" "$tmp/before" || exit 42
if [ "$target" = default ]; then
  if [ "$hasBackup" = true ]; then
    mv -f "$next" "$file" || exit 41
    rm -f "$managed" "$backup" || exit 46
  fi
  exit 0
fi
if cmp -s "$file" "$next"; then exit 0; fi

# Keep both snapshots beside the live file so they survive a template commit.
# The managed copy detects subsequent manual edits, even outside URI fields.
cp -p "$next" "$tmp/managed"
if [ "$hasBackup" = false ]; then ln "$tmp/before" "$backup" || exit 44; fi
if ! mv -f "$tmp/managed" "$managed" || ! mv -f "$next" "$file"; then
  if [ "$hasBackup" = true ]; then mv -f "$tmp/before" "$managed" || exit 46
  else rm -f "$managed" "$backup" || exit 46; fi
  exit 41
fi
`

// /bin/sh -ec SCRIPT sh [allowed main URLs...] or sh MAIN|default SECURITY|''.
// Inspect returns only an exact allowlist match, never a URI copied from guest data.
// Refresh takes no arguments and reads existing sources without editing them.
export function sourceScript(systemId, mode) {
  if (typeof systemId !== 'string' || !Object.hasOwn(systems, systemId) || !['inspect', 'apply', 'refresh'].includes(mode)) {
    throw new Error('不支持的软件源操作')
  }
  const { version, suite = '', dir, name, main, security = '' } = systems[systemId]
  const check = String.raw`
export LC_ALL=C
grep -Eq '^ID=("${systemId}"|${systemId})$' /etc/os-release &&
grep -Eq '^VERSION_ID=("${version}"|${version})$' /etc/os-release || exit 40
`
  const update = suite ? 'apt-get update -o APT::Update::Error-Mode=any' : 'apk update'
  const refresh = `update_indexes() { ${update} "$@" >/dev/null 2>&1 || exit 45; }\n`
  if (mode === 'refresh') return check + refresh + 'update_indexes\n'
  return check + String.raw`
dir=${dir}
name=${name}
suite='${suite}'
official=${main}
file=$dir/$name
backup=$dir/.$name.container-original
managed=$dir/.$name.container-managed
regular() { [ ! -L "$1" ] && [ -f "$1" ] && [ -r "$1" ] && [ -s "$1" ]; }
[ ! -L "$dir" ] && regular "$file" || exit 41
hasBackup=false
if [ -e "$backup" ] || [ -L "$backup" ]; then
  regular "$backup" || exit 44
  hasBackup=true
fi
unchanged() {
  if [ "$hasBackup" = true ]; then
    regular "$managed" && cmp -s "$file" "$managed"
  else
    [ ! -e "$managed" ] && [ ! -L "$managed" ]
  fi
}
valid_url() {
  case "$1" in
    *[!A-Za-z0-9._:/-]*|*/) return 1 ;;
    http://?*|https://?*) return 0 ;;
    *) return 1 ;;
  esac
}
parse() {
  awk -v suite="$suite" -v key='/usr/share/keyrings/${systemId}-archive-keyring' \
    -v main="$2" -v security="$3" -v managed="$4" '
  function remember(row, role, base,   pos) {
    if (!base || (urls[role] && urls[role] != base)) exit 42
    if (managed != "true" && base != (role == "main" ? "${main}" : "${security}")) exit 42
    urls[role] = base
    if (main) {
      pos = index(lines[row], base)
      lines[row] = substr(lines[row], 1, pos - 1) (role == "main" ? main : security) substr(lines[row], pos + length(base))
    }
  }
  { if (main) lines[NR] = $0 }
  ${suite ? deb822 : apk}
  END {
    if (!primary || !urls["main"] || (suite && !urls["security"])) exit 42
    if (main) for (i = 1; i <= NR; i++) print lines[i]
    else print urls["main"]
  }' "$1"
}
${mode === 'inspect' ? inspect : refresh + apply}`
}
