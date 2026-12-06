//go:build linux

package metrics

import (
	"bytes"
	"errors"
	"io"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"
)

type cpuTimes struct {
	total uint64
	idle  uint64
}

type netCounters struct {
	rx uint64
	tx uint64
}

type diskCounters struct {
	readBytes  uint64
	writeBytes uint64
	readOps    uint64
	writeOps   uint64
	readMS     uint64
	writeMS    uint64
	ioMS       uint64
	devices    int
}

type basicStats struct {
	diskTotal uint64
	diskUsed  uint64
	devices   []diskDevice
	loadAvg   string
	processes int
	tcpConn   int
	udpConn   int
}

type Collector struct {
	root       string
	statFS     func(string) (uint64, uint64, error)
	statPath   string
	memPath    string
	netPath    string
	fileBuffer []byte
	netWanted  map[string]bool

	prevCPU     cpuTimes
	hasCPU      bool
	prevNet     netCounters
	prevNetAt   time.Time
	netIface    string
	prevDisk    diskCounters
	prevDiskAt  time.Time
	diskIO      DiskIO
	basic       basicStats
	static      Metrics
	initialized bool
}

func ReadNetworkCounters(iface string) (uint64, uint64, error) {
	collector := New("/")
	collector.ResetNetwork(iface)
	counters, err := collector.readNetCounters()
	return counters.rx, counters.tx, err
}

func New(root string) *Collector {
	if root == "" {
		root = "/"
	}
	return &Collector{
		root: root, statFS: statFSUsage,
		statPath: filepath.Join(root, "proc/stat") + "\x00",
		memPath:  filepath.Join(root, "proc/meminfo") + "\x00",
		netPath:  filepath.Join(root, "proc/net/dev") + "\x00",
	}
}

func (c *Collector) ResetNetwork(iface string) {
	c.netIface = iface
	c.netWanted = interfaceSet(iface)
	c.prevNetAt = time.Time{}
}

func (c *Collector) Collect(now time.Time, iface string, full bool) (Metrics, bool) {
	if !c.initialized {
		c.loadStatic()
		full = true
	}
	c.initialized = true
	m := c.static
	cpu, boot, statErr := c.readProcStat()
	if statErr == nil {
		if c.hasCPU {
			m.CPU = round2(cpuPercent(c.prevCPU, cpu))
		}
		c.prevCPU = cpu
		c.hasCPU = true
		if boot > 0 {
			m.BootTime = boot * 1000
		}
	}
	mem := c.readMemInfo()
	m.RAMTotal = mem.total / 1024
	m.RAMUsed = usedMemory(mem) / 1024
	m.SwapTotal = mem.swapTotal / 1024
	m.SwapUsed = usedSwap(mem) / 1024
	if iface != c.netIface {
		c.ResetNetwork(iface)
	}
	net, netErr := c.readNetCounters()
	if netErr == nil {
		var rxSpeed, txSpeed uint64
		if !c.prevNetAt.IsZero() {
			elapsed := now.Sub(c.prevNetAt).Seconds()
			if elapsed > 0 {
				rxSpeed = uint64(float64(counterDelta(c.prevNet.rx, net.rx)) / elapsed)
				txSpeed = uint64(float64(counterDelta(c.prevNet.tx, net.tx)) / elapsed)
			}
		}
		m.NetRX = net.rx
		m.NetTX = net.tx
		m.NetInSpeed = rxSpeed
		m.NetOutSpeed = txSpeed
		c.prevNet = net
		c.prevNetAt = now
	} else {
		m.NetRX = c.prevNet.rx
		m.NetTX = c.prevNet.tx
		m.NetInSpeed = 0
		m.NetOutSpeed = 0
	}
	if full {
		if load, err := readLoadAvg(filepath.Join(c.root, "proc/loadavg")); err == nil {
			c.basic.loadAvg = load
		}
		c.basic.diskTotal, c.basic.diskUsed, c.basic.devices = readDiskUsage(filepath.Join(c.root, "proc/self/mountinfo"), c.statFS)
		c.basic.processes = readProcessCount(filepath.Join(c.root, "proc"))
		c.basic.tcpConn = readConnCount(filepath.Join(c.root, "proc/net/tcp")) + readConnCount(filepath.Join(c.root, "proc/net/tcp6"))
		c.basic.udpConn = readConnCount(filepath.Join(c.root, "proc/net/udp")) + readConnCount(filepath.Join(c.root, "proc/net/udp6"))
		current := readDiskCounters(filepath.Join(c.root, "proc/diskstats"), c.basic.devices)
		if !c.prevDiskAt.IsZero() {
			c.diskIO = diskIOStats(c.prevDisk, current, now.Sub(c.prevDiskAt).Seconds())
		}
		c.prevDisk = current
		c.prevDiskAt = now
	}
	m.LoadAvg = c.basic.loadAvg
	m.DiskTotal = c.basic.diskTotal
	m.DiskUsed = c.basic.diskUsed
	m.Disk = c.diskIO
	m.Processes = c.basic.processes
	m.TCPConn = c.basic.tcpConn
	m.UDPConn = c.basic.udpConn
	if m.IPv4 == "" {
		m.IPv4 = "0"
	}
	if m.IPv6 == "" {
		m.IPv6 = "0"
	}
	m.PingCT, m.LossCT = false, false
	m.PingCU, m.LossCU = false, false
	m.PingCM, m.LossCM = false, false
	m.PingBD, m.LossBD = false, false
	m.PingNode1, m.LossNode1 = false, false
	m.PingNode2, m.LossNode2 = false, false
	m.PingNode3, m.LossNode3 = false, false
	m.PingNode4, m.LossNode4 = false, false
	return m, netErr == nil
}

func (c *Collector) loadStatic() {
	c.static.OS = readOSName(filepath.Join(c.root, "etc/os-release"))
	c.static.Arch = runtime.GOARCH
	c.static.Kernel = kernelVersion()
	c.static.CPUInfo = readCPUInfo(filepath.Join(c.root, "proc/cpuinfo"))
	c.static.CPUCores = runtime.NumCPU()
	c.static.GPUInfo = readGPUs(c.root)
}

func (c *Collector) readProcStat() (cpuTimes, int64, error) {
	var cpu cpuTimes
	var boot int64
	data, err := c.readProcFile(c.statPath)
	if err != nil {
		return cpu, boot, err
	}
	forEachLine(data, func(line []byte) {
		if hasPrefix(line, "cpu ") {
			rest := line[4:]
			for i := range 8 {
				rest = trimLeftSpace(rest)
				if len(rest) == 0 {
					break
				}
				end := bytes.IndexAny(rest, " \t\r\n")
				if end < 0 {
					end = len(rest)
				}
				value := parseUintBytes(rest[:end])
				cpu.total += value
				if i == 3 || i == 4 {
					cpu.idle += value
				}
				rest = rest[end:]
			}
		} else if hasPrefix(line, "btime ") {
			boot = int64(parseUintBytes(line[6:]))
		}
	})
	return cpu, boot, nil
}

func cpuPercent(prev, current cpuTimes) float64 {
	total := counterDelta(prev.total, current.total)
	idle := counterDelta(prev.idle, current.idle)
	if total == 0 || idle > total {
		return 0
	}
	return float64(total-idle) * 100 / float64(total)
}

type memoryInfo struct {
	total     uint64
	available uint64
	free      uint64
	buffers   uint64
	cached    uint64
	swapTotal uint64
	swapFree  uint64
}

func (c *Collector) readMemInfo() memoryInfo {
	var m memoryInfo
	data, _ := c.readProcFile(c.memPath)
	forEachLine(data, func(line []byte) {
		colon := bytes.IndexByte(line, ':')
		if colon < 0 {
			return
		}
		value := parseUintBytes(line[colon+1:])
		switch string(line[:colon]) {
		case "MemTotal":
			m.total = value
		case "MemAvailable":
			m.available = value
		case "MemFree":
			m.free = value
		case "Buffers":
			m.buffers = value
		case "Cached":
			m.cached = value
		case "SwapTotal":
			m.swapTotal = value
		case "SwapFree":
			m.swapFree = value
		}
	})
	return m
}

func usedMemory(m memoryInfo) uint64 {
	available := m.available
	if available == 0 {
		available = m.free + m.buffers + m.cached
	}
	return counterDelta(available, m.total)
}

func usedSwap(m memoryInfo) uint64 {
	return counterDelta(m.swapFree, m.swapTotal)
}

func readLoadAvg(path string) (string, error) {
	data, err := readSmallText(path)
	if err != nil {
		return "", err
	}
	fields := strings.Fields(data)
	if len(fields) < 3 {
		return "", errors.New("invalid loadavg")
	}
	return strings.Join(fields[:3], " "), nil
}

func (c *Collector) readNetCounters() (netCounters, error) {
	var total netCounters
	matched := 0
	data, err := c.readProcFile(c.netPath)
	if err != nil {
		return total, err
	}
	forEachLine(data, func(line []byte) {
		colon := bytes.IndexByte(line, ':')
		if colon < 0 {
			return
		}
		name := trimSpaceBytes(line[:colon])
		if !c.includeInterface(name) {
			return
		}
		raw := line[colon+1:]
		if len(fieldBytes(raw, 15)) == 0 {
			return
		}
		total.rx += parseUintBytes(fieldBytes(raw, 0))
		total.tx += parseUintBytes(fieldBytes(raw, 8))
		matched++
	})
	if matched == 0 {
		return total, errors.New("no matching network interfaces")
	}
	return total, nil
}

func interfaceSet(raw string) map[string]bool {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	out := make(map[string]bool)
	for _, item := range strings.Split(raw, ",") {
		if item = strings.TrimSpace(item); item != "" {
			out[item] = true
		}
	}
	return out
}

func (c *Collector) includeInterface(name []byte) bool {
	for _, prefix := range []string{"lo", "br", "cni", "docker", "podman", "flannel", "veth", "virbr", "vmbr", "tap", "fwbr", "fwpr", "tailscale", "tun", "wg", "wireguard", "ipsec", "gre", "gretap", "ipip", "sit", "ip6tnl", "zerotier"} {
		if hasPrefix(name, prefix) {
			return false
		}
	}
	if len(c.netWanted) == 0 {
		return true
	}
	nameString := string(name)
	for pattern := range c.netWanted {
		if pattern == nameString {
			return true
		}
		if matched, _ := filepath.Match(pattern, nameString); matched {
			return true
		}
	}
	return false
}

type mountEntry struct {
	device  string
	mount   string
	fsType  string
	options string
}

func readDiskUsage(path string, statFS func(string) (uint64, uint64, error)) (uint64, uint64, []diskDevice) {
	var total, used uint64
	var devices []diskDevice
	seen := make(map[string]bool)
	_ = scanLines(path, func(line string) {
		separator := strings.Index(line, " - ")
		if separator < 0 {
			return
		}
		left, right := line[:separator], line[separator+3:]
		entry := mountEntry{
			device:  nthField(right, 1),
			mount:   unescapeMount(nthField(left, 4)),
			fsType:  nthField(right, 0),
			options: nthField(left, 5),
		}
		if entry.device == "" || entry.mount == "" || entry.fsType == "" {
			return
		}
		if !includeMount(entry) {
			return
		}
		key := nthField(left, 2)
		if key == "" || seen[key] {
			return
		}
		seen[key] = true
		bytesTotal, bytesUsed, err := statFS(entry.mount)
		if err != nil || bytesTotal == 0 {
			return
		}
		total += bytesTotal / (1024 * 1024)
		used += bytesUsed / (1024 * 1024)
		devices = append(devices, diskDevice{key: key})
	})
	return total, used, devices
}

func includeMount(entry mountEntry) bool {
	if entry.mount == "/" {
		return true
	}
	mount := strings.ToLower(entry.mount)
	for _, prefix := range []string{"/tmp", "/var/tmp", "/dev", "/run", "/var/lib/containers", "/var/lib/docker", "/proc", "/sys", "/etc/resolv.conf", "/etc/host", "/nix/store"} {
		if mount == prefix || strings.HasPrefix(mount, prefix+"/") {
			return false
		}
	}
	fsType := strings.ToLower(entry.fsType)
	if fsType == "fuseblk" {
		return true
	}
	for _, excluded := range []string{"autofs", "trimafs", "tmpfs", "devtmpfs", "udev", "nfs", "nfs4", "cifs", "smb", "vboxsf", "9p", "fuse", "overlay", "proc", "devpts", "sysfs", "cgroup", "mqueue", "hugetlbfs", "debugfs", "binfmt_misc", "securityfs", "tracefs", "pstore", "bpf", "ramfs", "rpc_pipefs", "fusectl"} {
		if fsType == excluded || strings.HasPrefix(fsType, excluded) {
			return false
		}
	}
	if strings.Contains(entry.options, "remote") || strings.Contains(entry.options, "network") {
		return false
	}
	return !strings.HasPrefix(entry.device, "/dev/loop")
}

var mountEscapes = strings.NewReplacer(`\040`, " ", `\011`, "\t", `\012`, "\n", `\134`, `\`)

func unescapeMount(value string) string {
	if !strings.Contains(value, `\`) {
		return value
	}
	return mountEscapes.Replace(value)
}

func statFSUsage(path string) (uint64, uint64, error) {
	var st syscall.Statfs_t
	if err := syscall.Statfs(path, &st); err != nil {
		return 0, 0, err
	}
	if st.Blocks < st.Bfree || st.Bsize <= 0 {
		return 0, 0, errors.New("invalid statfs result")
	}
	total := st.Blocks * uint64(st.Bsize)
	used := (st.Blocks - st.Bfree) * uint64(st.Bsize)
	return total, used, nil
}

type diskDevice struct {
	key string
}

func readDiskCounters(path string, devices []diskDevice) diskCounters {
	if len(devices) == 0 {
		return diskCounters{}
	}
	wanted := make(map[string]bool, len(devices))
	for _, device := range devices {
		wanted[device.key] = true
	}
	var total diskCounters
	_ = scanLines(path, func(line string) {
		fields := strings.Fields(line)
		if len(fields) < 14 || !wanted[fields[0]+":"+fields[1]] {
			return
		}
		readOps, _ := strconv.ParseUint(fields[3], 10, 64)
		readSectors, _ := strconv.ParseUint(fields[5], 10, 64)
		readMS, _ := strconv.ParseUint(fields[6], 10, 64)
		writeOps, _ := strconv.ParseUint(fields[7], 10, 64)
		writeSectors, _ := strconv.ParseUint(fields[9], 10, 64)
		writeMS, _ := strconv.ParseUint(fields[10], 10, 64)
		ioMS, _ := strconv.ParseUint(fields[12], 10, 64)
		total.readOps += readOps
		total.readBytes += readSectors * 512
		total.readMS += readMS
		total.writeOps += writeOps
		total.writeBytes += writeSectors * 512
		total.writeMS += writeMS
		total.ioMS += ioMS
		total.devices++
	})
	return total
}

func diskIOStats(prev, current diskCounters, elapsed float64) DiskIO {
	if elapsed <= 0 || prev.devices == 0 || current.devices == 0 {
		return DiskIO{}
	}
	readBytes := counterDelta(prev.readBytes, current.readBytes)
	writeBytes := counterDelta(prev.writeBytes, current.writeBytes)
	readOps := counterDelta(prev.readOps, current.readOps)
	writeOps := counterDelta(prev.writeOps, current.writeOps)
	readMS := counterDelta(prev.readMS, current.readMS)
	writeMS := counterDelta(prev.writeMS, current.writeMS)
	ioMS := counterDelta(prev.ioMS, current.ioMS)
	ops := readOps + writeOps
	await := 0.0
	if ops > 0 {
		await = float64(readMS+writeMS) / float64(ops)
	}
	util := float64(ioMS) / elapsed / 10 / float64(current.devices)
	return DiskIO{
		ReadBPS:   round2(float64(readBytes) / elapsed),
		WriteBPS:  round2(float64(writeBytes) / elapsed),
		ReadIOPS:  round2(float64(readOps) / elapsed),
		WriteIOPS: round2(float64(writeOps) / elapsed),
		AwaitMS:   round2(await),
		Util:      round2(math.Min(100, math.Max(0, util))),
	}
}

func readProcessCount(path string) int {
	directory, err := os.Open(path)
	if err != nil {
		return 0
	}
	defer directory.Close()
	count := 0
	for {
		names, err := directory.Readdirnames(256)
		for _, name := range names {
			if _, err := strconv.Atoi(name); err == nil {
				count++
			}
		}
		if err != nil {
			return count
		}
	}
}

func readConnCount(path string) int {
	count := 0
	_ = scanLines(path, func(line string) {
		if nthField(line, 0) == "sl" || nthField(line, 3) == "" {
			return
		}
		if strings.Contains(path, "/tcp") && nthField(line, 3) != "01" {
			return
		}
		count++
	})
	return count
}

func readOSName(path string) string {
	values := make(map[string]string)
	_ = scanLines(path, func(line string) {
		key, value, ok := strings.Cut(line, "=")
		if ok {
			values[key] = strings.Trim(value, `"`)
		}
	})
	if name := values["PRETTY_NAME"]; name != "" {
		return name
	}
	if name := values["ID"]; name != "" {
		return name
	}
	return "Linux"
}

func readCPUInfo(path string) string {
	value := ""
	_ = scanLines(path, func(line string) {
		if value != "" {
			return
		}
		key, raw, ok := strings.Cut(line, ":")
		if !ok {
			return
		}
		switch strings.TrimSpace(key) {
		case "model name", "Hardware", "Processor":
			value = strings.TrimSpace(raw)
		}
	})
	if value == "" {
		return runtime.GOARCH
	}
	return value
}

func kernelVersion() string {
	var uts syscall.Utsname
	if err := syscall.Uname(&uts); err != nil {
		return runtime.GOOS
	}
	var b strings.Builder
	for _, char := range uts.Release {
		if char == 0 {
			break
		}
		b.WriteByte(byte(char))
	}
	return b.String()
}

func readGPUs(root string) []GPU {
	paths, _ := filepath.Glob(filepath.Join(root, "proc/driver/nvidia/gpus/*/information"))
	var gpus []GPU
	for _, path := range paths {
		var gpu GPU
		gpu.ID = filepath.Base(filepath.Dir(path))
		_ = scanLines(path, func(line string) {
			if strings.HasPrefix(line, "Model:") {
				gpu.Name = strings.TrimSpace(strings.TrimPrefix(line, "Model:"))
			}
		})
		if gpu.Name != "" {
			gpus = append(gpus, gpu)
		}
	}
	return gpus
}

func forEachLine(data []byte, fn func([]byte)) {
	for len(data) > 0 {
		line := data
		if index := bytes.IndexByte(data, '\n'); index >= 0 {
			line, data = data[:index], data[index+1:]
		} else {
			data = nil
		}
		if len(line) > 0 && line[len(line)-1] == '\r' {
			line = line[:len(line)-1]
		}
		fn(line)
	}
}

func trimLeftSpace(data []byte) []byte {
	for len(data) > 0 && (data[0] == ' ' || data[0] == '\t' || data[0] == '\r' || data[0] == '\n') {
		data = data[1:]
	}
	return data
}

func trimSpaceBytes(data []byte) []byte {
	data = trimLeftSpace(data)
	for len(data) > 0 && (data[len(data)-1] == ' ' || data[len(data)-1] == '\t' || data[len(data)-1] == '\r' || data[len(data)-1] == '\n') {
		data = data[:len(data)-1]
	}
	return data
}

func hasPrefix(data []byte, prefix string) bool {
	return len(data) >= len(prefix) && string(data[:len(prefix)]) == prefix
}

func fieldBytes(data []byte, wanted int) []byte {
	field, start := 0, -1
	for i, char := range data {
		space := char == ' ' || char == '\t' || char == '\r' || char == '\n'
		if space && start >= 0 {
			if field == wanted {
				return data[start:i]
			}
			field++
			start = -1
		} else if !space && start < 0 {
			start = i
		}
	}
	if start >= 0 && field == wanted {
		return data[start:]
	}
	return nil
}

func parseUintBytes(data []byte) uint64 {
	var value uint64
	for _, char := range data {
		if char < '0' || char > '9' {
			if value != 0 {
				break
			}
			continue
		}
		value = value*10 + uint64(char-'0')
	}
	return value
}

func (c *Collector) readProcFile(path string) ([]byte, error) {
	if cap(c.fileBuffer) < 64<<10 {
		c.fileBuffer = make([]byte, 64<<10)
	}
	fd, _, errno := syscall.Syscall6(
		syscall.SYS_OPENAT, ^uintptr(99), uintptr(unsafe.Pointer(unsafe.StringData(path))),
		uintptr(syscall.O_RDONLY|syscall.O_CLOEXEC), 0, 0, 0,
	)
	runtime.KeepAlive(path)
	if errno != 0 {
		return nil, errno
	}
	total := 0
	for {
		if total == len(c.fileBuffer) {
			c.fileBuffer = append(c.fileBuffer, make([]byte, len(c.fileBuffer))...)
		}
		buffer := c.fileBuffer[total:]
		n, _, errno := syscall.Syscall6(syscall.SYS_READ, fd, uintptr(unsafe.Pointer(unsafe.SliceData(buffer))), uintptr(len(buffer)), 0, 0, 0)
		if errno == syscall.EINTR {
			continue
		}
		if errno != 0 {
			syscall.Close(int(fd))
			return nil, errno
		}
		if n == 0 {
			syscall.Close(int(fd))
			return c.fileBuffer[:total], nil
		}
		total += int(n)
		if int(n) < len(buffer) {
			syscall.Close(int(fd))
			return c.fileBuffer[:total], nil
		}
	}
}

var readBuffers = sync.Pool{New: func() any { return make([]byte, 0, 64<<10) }}

func readSmallText(path string) (string, error) {
	buffer := readBuffers.Get().([]byte)[:0]
	defer func() { readBuffers.Put(buffer[:0]) }()
	file, err := os.Open(path)
	if err != nil {
		return "", err
	}
	defer file.Close()
	for {
		if len(buffer) == cap(buffer) {
			if cap(buffer) >= 8<<20 {
				return "", errors.New("proc file is too large")
			}
			buffer = append(buffer, make([]byte, cap(buffer))...)
		}
		available := cap(buffer) - len(buffer)
		n, readErr := file.Read(buffer[len(buffer):cap(buffer)])
		buffer = buffer[:len(buffer)+n]
		if n > 0 && (readErr == io.EOF || (strings.Contains(path, "/proc/") && n < available)) {
			return string(buffer), nil
		}
		if readErr == io.EOF {
			return string(buffer), nil
		}
		if readErr != nil {
			return "", readErr
		}
	}
}

func scanLines(path string, fn func(string)) error {
	text, err := readSmallText(path)
	if err != nil {
		return err
	}
	for len(text) > 0 {
		line := text
		if index := strings.IndexByte(text, '\n'); index >= 0 {
			line, text = text[:index], text[index+1:]
		} else {
			text = ""
		}
		fn(strings.TrimSuffix(line, "\r"))
	}
	return nil
}

func nthField(value string, wanted int) string {
	field, start := 0, -1
	for i := range len(value) {
		space := value[i] == ' ' || value[i] == '\t' || value[i] == '\n' || value[i] == '\r'
		if space && start >= 0 {
			if field == wanted {
				return value[start:i]
			}
			field++
			start = -1
		} else if !space && start < 0 {
			start = i
		}
	}
	if start >= 0 && field == wanted {
		return value[start:]
	}
	return ""
}

func counterDelta(prev, current uint64) uint64 {
	if current < prev {
		return 0
	}
	return current - prev
}

func round2(value float64) float64 {
	return math.Round(value*100) / 100
}
