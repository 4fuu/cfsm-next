#!/bin/sh
set -eu

REPO="4fuu/cfsm-next"
INSTALL_VERSION="latest"
GITHUB_PROXY=""

for arg in "$@"; do
    case "$arg" in
        --install-version=*) INSTALL_VERSION="${arg#*=}" ;;
        --install-version) ;;
        --install-ghproxy=*) GITHUB_PROXY="${arg#*=}" ;;
        --install-ghproxy) ;;
    esac
done

next_value=""
for arg in "$@"; do
    if [ -n "$next_value" ]; then
        case "$next_value" in
            version) INSTALL_VERSION="$arg" ;;
            proxy) GITHUB_PROXY="$arg" ;;
        esac
        next_value=""
        continue
    fi
    case "$arg" in
        --install-version) next_value="version" ;;
        --install-ghproxy) next_value="proxy" ;;
    esac
done

log() {
    printf '%s\n' "$*"
}

die() {
    printf '[ERROR] %s\n' "$*" >&2
    exit 1
}

detect_os() {
    case "$(uname -s 2>/dev/null || printf unknown)" in
        Linux) printf linux ;;
        *) die "this agent currently supports Linux only" ;;
    esac
}

detect_arch() {
    case "$(uname -m 2>/dev/null || printf unknown)" in
        x86_64|amd64) printf amd64 ;;
        aarch64|arm64) printf arm64 ;;
        i386|i686) printf 386 ;;
        armv5*) printf armv5 ;;
        armv6*) printf armv6 ;;
        armv7*|armv8l) printf armv7 ;;
        *) die "unsupported architecture: $(uname -m 2>/dev/null || printf unknown)" ;;
    esac
}

download() {
    url="$1"
    out="$2"
    if command -v curl >/dev/null 2>&1; then
        if [ -n "${GITHUB_TOKEN:-}" ]; then
            curl -fL --connect-timeout 10 -m 120 -H "Authorization: Bearer $GITHUB_TOKEN" -o "$out" "$url"
        else
            curl -fL --connect-timeout 10 -m 120 -o "$out" "$url"
        fi
    elif command -v wget >/dev/null 2>&1; then
        if [ -n "${GITHUB_TOKEN:-}" ]; then
            wget --header="Authorization: Bearer $GITHUB_TOKEN" -O "$out" "$url"
        else
            wget -O "$out" "$url"
        fi
    else
        die "curl or wget is required"
    fi
}

run_payload() {
    bin="$1"
    shift
    if [ "$#" -eq 0 ]; then
        "$bin" install
    else
        "$bin" "$@"
    fi
}

dir_has_noexec() {
    dir="$1"
    if command -v findmnt >/dev/null 2>&1; then
        options="$(findmnt -no OPTIONS -T "$dir" 2>/dev/null || true)"
        case ",$options," in
            *,noexec,*) return 0 ;;
        esac
    fi
    return 1
}

stage_and_run() {
    dir="$1"
    shift
    [ -n "$dir" ] || return 125
    if dir_has_noexec "$dir"; then
        return 126
    fi
    mkdir -p "$dir" 2>/dev/null || return 125
    stage="$dir/.cfsm-agent-bootstrap.$$"
    if cp "$tmp" "$stage" 2>/dev/null && chmod +x "$stage" 2>/dev/null; then
        if run_payload "$stage" "$@"; then
            rm -f "$stage"
            return 0
        else
            status=$?
            rm -f "$stage"
            return "$status"
        fi
    fi
    rm -f "$stage"
    return 125
}

os_name="$(detect_os)"
arch_name="$(detect_arch)"
asset="cfsm-agent-${os_name}-${arch_name}"
if [ "$INSTALL_VERSION" = "latest" ]; then
    release_path="latest/download"
else
    release_path="download/$INSTALL_VERSION"
fi
url="https://github.com/$REPO/releases/$release_path/$asset"
if [ -n "$GITHUB_PROXY" ] && [ "${url#"${GITHUB_PROXY%/}/"}" = "$url" ]; then
    url="${GITHUB_PROXY%/}/$url"
fi

tmp_dir="${TMPDIR:-/tmp}"
tmp="${tmp_dir%/}/cfsm-agent-bootstrap.$$"
trap 'rm -f "$tmp"' EXIT INT TERM

log "CF Server Monitor Agent installer"
log "  target: $os_name/$arch_name"
log "  asset : $asset"
log "  url   : $url"
download "$url" "$tmp"
chmod +x "$tmp"

if ! dir_has_noexec "$tmp_dir"; then
    if run_payload "$tmp" "$@"; then
        exit 0
    else
        status=$?
        if [ "$status" -ne 126 ]; then
            exit "$status"
        fi
    fi
fi

log "[WARN] cannot execute from $tmp_dir; trying an executable staging directory"
if [ -n "${HOME:-}" ] && stage_and_run "$HOME/.cfsm-agent/tmp" "$@"; then
    exit 0
fi
for dir in /usr/local/bin /usr/bin /root .; do
    if stage_and_run "$dir" "$@"; then
        exit 0
    else
        status=$?
        if [ "$status" -ne 125 ] && [ "$status" -ne 126 ]; then
            exit "$status"
        fi
    fi
done
die "downloaded binary could not be executed"
