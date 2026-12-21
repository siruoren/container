#!/bin/sh
# Install the Darwin/amd64 Docker client without touching the user's Docker config.
set -eu
umask 077
here=$(CDPATH='' cd -- "$(dirname "$0")" && pwd)
export PATH=/usr/bin:/bin:/usr/sbin:/sbin TMPDIR=/private/tmp

fail() { printf '%s\n' "$*" >&2; exit 1; }
[ "$#" -eq 0 ] || fail 'Usage: [CONTAINER_DOCKER_ROOT=/absolute/path] tools/docker/install-client.sh'
[ "$(id -u)" -ne 0 ] || fail 'Run as your own user, without sudo.'
[ "$(uname -sm)" = 'Darwin x86_64' ] || fail 'This client requires Intel macOS.'
root=${CONTAINER_DOCKER_ROOT:-"$HOME/.local/share/container-intel/docker"}
case "$root" in /*) ;; *) fail 'CONTAINER_DOCKER_ROOT must be an absolute path.' ;; esac
client=$root/client
files='libexec/docker cli-plugins/docker-compose cli-plugins/docker-buildx bin/docker bin/docker-compose'
for dir in "$client" "$client/bin" "$client/libexec" "$client/cli-plugins"; do
    [ ! -L "$dir" ] || fail "Refusing to install through symlink $dir"
done
for file in $files; do
    [ ! -L "$client/$file" ] && [ ! -d "$client/$file" ] || fail "Unexpected install target $client/$file"
done

work=$(mktemp -d "$TMPDIR/container-intel-client.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
trap 'exit 1' HUP INT TERM
mkdir "$work/bin" "$work/libexec" "$work/cli-plugins"

# Check each release asset before extracting it or granting execute permission.
fetch() {
    printf 'Downloading %s\n' "$1"
    curl -q --proto '=https' -fsSL --retry 3 --retry-all-errors --connect-timeout 20 -o "$work/$2" "$1"
    printf '%s  %s\n' "$3" "$work/$2" | shasum -a 256 -c -
}
fetch https://download.docker.com/mac/static/stable/x86_64/docker-29.10.2.tgz docker.tgz \
    9c6e016313cca6e838e902a8506e3da2aed0ebcbe0f1d40ca483e65e5523a14d
# Stream only the CLI, ignoring the archive's paths, permissions and other entries.
tar -xOf "$work/docker.tgz" docker/docker > "$work/libexec/docker"
fetch https://github.com/docker/compose/releases/download/v5.8.1/docker-compose-darwin-x86_64 cli-plugins/docker-compose \
    59ddcb7f6a077b2b11b361fca4c62a1de20fd44054ec6c98188c9bb993db4fbb
fetch https://github.com/docker/buildx/releases/download/v0.39.1/buildx-v0.39.1.darwin-amd64 cli-plugins/docker-buildx \
    52f6c18ba57d1d103aaaecd9c38087af124909c83aa8aa66fd6f130fc6c0619d

cat > "$work/bin/docker" <<'WRAPPER'
#!/bin/sh
set -eu
DOCKER_CONFIG=$(CDPATH='' cd -P -- "$(/usr/bin/dirname "$0")/.." && pwd -P)
export DOCKER_CONFIG PATH="$DOCKER_CONFIG/bin:$PATH"
case "${0##*/}" in
    docker-compose) exec "$DOCKER_CONFIG/cli-plugins/docker-compose" "$@" ;;
    *) exec "$DOCKER_CONFIG/libexec/docker" "$@" ;;
esac
WRAPPER
cp "$work/bin/docker" "$work/bin/docker-compose"
for file in $files; do chmod 700 "$work/$file"; done

# Exercise the real plugin discovery path before replacing any installed files.
(
    cd "$work"
    smoke() { env -i HOME="$work" PATH="$PATH" TMPDIR="$TMPDIR" "$@"; }
    smoke ./bin/docker --version
    smoke ./bin/docker compose version
    smoke ./bin/docker buildx version
    smoke ./bin/docker-compose --version
)
mkdir -p "$client/bin" "$client/libexec" "$client/cli-plugins"
for file in $files; do mv -f "$work/$file" "$client/$file"; done
sh "$here/install-desktop.sh"
printf 'Installed Docker client in %s\n' "$client/bin"
