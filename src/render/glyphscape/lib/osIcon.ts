/**
 * The hub's `/os-icons/<file>` for a reported OS name, picked the way the hub's
 * own `src/frontend/utils/osIcon.js` picks it: the first entry with a keyword
 * contained in the lower-cased name wins, else `os-unknown.svg`. The order and
 * keywords are copied from the hub so a node shows the same logo in the theme
 * and in the admin panel; keep them in step with it.
 */
const OS_ICONS: [file: string, keywords: string[]][] = [
  ["os-alma.svg", ["alma", "almalinux"]],
  ["os-alpine.webp", ["alpine", "alpine linux"]],
  ["os-centos.svg", ["centos", "cent os"]],
  ["os-debian.svg", ["debian", "debian gnu/linux", "deb"]],
  ["os-ubuntu.svg", ["ubuntu", "elementary"]],
  ["os-macos.svg", ["macos", "mac os", "darwin", "os x"]],
  ["os-windows.svg", ["windows", "win32", "win64", "win10", "win11", "win server", "microsoft"]],
  ["os-arch.svg", ["arch", "archlinux", "arch linux"]],
  ["os-kail.svg", ["kail", "kali", "kali linux"]],
  ["os-istore.png", ["istore", "istoreos", "istore os"]],
  ["os-openwrt.svg", ["openwrt", "open wrt", "open-wrt", "qwrt", "kwrt"]],
  ["os-openwrt.svg", ["immortalwrt", "immortal", "emmortal"]],
  ["os-nix.svg", ["nixos", "nix os", "nix"]],
  ["os-rocky.svg", ["rocky", "rocky linux"]],
  ["os-fedora.svg", ["fedora"]],
  ["os-openSUSE.svg", ["opensuse", "open suse", "suse"]],
  ["os-gentoo.svg", ["gentoo"]],
  ["os-redhat.svg", ["redhat", "rhel", "red hat"]],
  ["os-mint.svg", ["mint", "linux mint"]],
  ["os-manjaro-.svg", ["manjaro"]],
  ["os-armbian.png", ["armbox", "armbian"]],
  ["os-synology.ico", ["synology", "dsm", "synology dsm"]],
  ["os-proxmox.ico", ["proxmox", "proxmox ve", "pve"]],
  ["os-alibaba.svg", ["alibaba", "aliyun", "alinux", "anolis", "openanolis", "阿里", "龙蜥"]],
  ["os-opencloud.svg", ["opencloud", "opencloudos", "opencloud os"]],
  ["os-oracle.svg", ["oracle", "oracle linux"]],
  // Not in the hub's table: 32-bit Raspberry Pi OS reports "Raspbian GNU/Linux",
  // with no "deb" in it. Last, so it changes nothing the hub's entries match.
  ["os-debian.svg", ["raspbian"]],
]

export function osIconFile(os: string): string {
  const name = String(os || "").toLowerCase().trim()
  if (!name) return "os-unknown.svg"
  return OS_ICONS.find(([, keys]) => keys.some((k) => name.includes(k)))?.[0] ?? "os-unknown.svg"
}
