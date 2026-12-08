package metrics

type DiskIO struct {
	ReadBPS   float64 `json:"read_bps"`
	WriteBPS  float64 `json:"write_bps"`
	ReadIOPS  float64 `json:"read_iops"`
	WriteIOPS float64 `json:"write_iops"`
	AwaitMS   float64 `json:"await_ms"`
	Util      float64 `json:"util"`
}

type GPU struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Info     any    `json:"info"`
	MemUsed  any    `json:"mem_used,omitempty"`
	MemTotal any    `json:"mem_total,omitempty"`
	SMClock  any    `json:"sm_clock,omitempty"`
	Power    any    `json:"power,omitempty"`
}

type Metrics struct {
	CPU          float64 `json:"cpu"`
	RAMTotal     uint64  `json:"ram_total"`
	RAMUsed      uint64  `json:"ram_used"`
	SwapTotal    uint64  `json:"swap_total"`
	SwapUsed     uint64  `json:"swap_used"`
	DiskTotal    uint64  `json:"disk_total"`
	DiskUsed     uint64  `json:"disk_used"`
	Disk         DiskIO  `json:"disk"`
	LoadAvg      string  `json:"load_avg"`
	BootTime     int64   `json:"boot_time"`
	NetRX        uint64  `json:"net_rx"`
	NetTX        uint64  `json:"net_tx"`
	NetRXMonthly uint64  `json:"net_rx_monthly"`
	NetTXMonthly uint64  `json:"net_tx_monthly"`
	NetInSpeed   uint64  `json:"net_in_speed"`
	NetOutSpeed  uint64  `json:"net_out_speed"`
	OS           string  `json:"os"`
	Arch         string  `json:"arch"`
	Kernel       string  `json:"kernel_version"`
	CPUInfo      string  `json:"cpu_info"`
	CPUCores     int     `json:"cpu_cores"`
	GPUInfo      []GPU   `json:"gpu_info"`
	Processes    int     `json:"processes"`
	TCPConn      int     `json:"tcp_conn"`
	UDPConn      int     `json:"udp_conn"`
	IPv4         string  `json:"ip_v4"`
	IPv6         string  `json:"ip_v6"`
	PingCT       any     `json:"ping_ct"`
	PingCU       any     `json:"ping_cu"`
	PingCM       any     `json:"ping_cm"`
	PingBD       any     `json:"ping_bd"`
	PingNode1    any     `json:"ping_node_1"`
	PingNode2    any     `json:"ping_node_2"`
	PingNode3    any     `json:"ping_node_3"`
	PingNode4    any     `json:"ping_node_4"`
	LossCT       any     `json:"loss_ct"`
	LossCU       any     `json:"loss_cu"`
	LossCM       any     `json:"loss_cm"`
	LossBD       any     `json:"loss_bd"`
	LossNode1    any     `json:"loss_node_1"`
	LossNode2    any     `json:"loss_node_2"`
	LossNode3    any     `json:"loss_node_3"`
	LossNode4    any     `json:"loss_node_4"`
}

type SampleMetrics struct {
	CPU         float64 `json:"cpu"`
	RAMTotal    uint64  `json:"ram_total"`
	RAMUsed     uint64  `json:"ram_used"`
	SwapTotal   uint64  `json:"swap_total"`
	SwapUsed    uint64  `json:"swap_used"`
	NetInSpeed  uint64  `json:"net_in_speed"`
	NetOutSpeed uint64  `json:"net_out_speed"`
	PingCT      any     `json:"ping_ct"`
	LossCT      any     `json:"loss_ct"`
	PingCU      any     `json:"ping_cu"`
	LossCU      any     `json:"loss_cu"`
	PingCM      any     `json:"ping_cm"`
	LossCM      any     `json:"loss_cm"`
	PingBD      any     `json:"ping_bd"`
	LossBD      any     `json:"loss_bd"`
	PingNode1   any     `json:"ping_node_1"`
	LossNode1   any     `json:"loss_node_1"`
	PingNode2   any     `json:"ping_node_2"`
	LossNode2   any     `json:"loss_node_2"`
	PingNode3   any     `json:"ping_node_3"`
	LossNode3   any     `json:"loss_node_3"`
	PingNode4   any     `json:"ping_node_4"`
	LossNode4   any     `json:"loss_node_4"`
}

type Sample struct {
	TS      int64         `json:"ts"`
	Metrics SampleMetrics `json:"metrics"`
}

// Sample carries the probes of its moment as well, so a report that backfills
// what was sampled while the Hub was unreachable keeps the latency history.
func (m Metrics) Sample(ts int64) Sample {
	return Sample{TS: ts, Metrics: SampleMetrics{
		CPU: m.CPU, RAMTotal: m.RAMTotal, RAMUsed: m.RAMUsed,
		SwapTotal: m.SwapTotal, SwapUsed: m.SwapUsed,
		NetInSpeed: m.NetInSpeed, NetOutSpeed: m.NetOutSpeed,
		PingCT: m.PingCT, LossCT: m.LossCT,
		PingCU: m.PingCU, LossCU: m.LossCU,
		PingCM: m.PingCM, LossCM: m.LossCM,
		PingBD: m.PingBD, LossBD: m.LossBD,
		PingNode1: m.PingNode1, LossNode1: m.LossNode1,
		PingNode2: m.PingNode2, LossNode2: m.LossNode2,
		PingNode3: m.PingNode3, LossNode3: m.LossNode3,
		PingNode4: m.PingNode4, LossNode4: m.LossNode4,
	}}
}

func (m *Metrics) SetProbe(key string, rtt any, loss any) {
	switch key {
	case "ct":
		m.PingCT, m.LossCT = rtt, loss
	case "cu":
		m.PingCU, m.LossCU = rtt, loss
	case "cm":
		m.PingCM, m.LossCM = rtt, loss
	case "bd":
		m.PingBD, m.LossBD = rtt, loss
	case "node_1":
		m.PingNode1, m.LossNode1 = rtt, loss
	case "node_2":
		m.PingNode2, m.LossNode2 = rtt, loss
	case "node_3":
		m.PingNode3, m.LossNode3 = rtt, loss
	case "node_4":
		m.PingNode4, m.LossNode4 = rtt, loss
	}
}
