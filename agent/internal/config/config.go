package config

import (
	"bufio"
	"bytes"
	"crypto/md5"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

const (
	SchemaVersion = "7"
	DefaultMD5    = "none"
)

var interfacePattern = regexp.MustCompile(`^[A-Za-z0-9_.:\-*?\[\]]+$`)

type Config struct {
	ServerID          string
	Secret            string
	WorkerURL         string
	Name              string
	Instance          string
	CollectInterval   int
	ReportInterval    int
	WSSReportInterval int
	ResetDay          int
	ConnectionMode    string
	PingMode          string
	Interface         string
	CTNode            string
	CUNode            string
	CMNode            string
	BDNode            string
	Node1             string
	Node2             string
	Node3             string
	Node4             string
	PingSource        string
	UserAgent         string
	ConfigMD5         string
	Debug             bool

	PendingRXCorrection *float64
	PendingTXCorrection *float64
}

func Default() Config {
	return Config{
		CollectInterval:   0,
		ReportInterval:    60,
		WSSReportInterval: 2,
		ResetDay:          1,
		ConnectionMode:    "auto",
		PingMode:          "tcp",
		UserAgent:         "cfsm-next",
		ConfigMD5:         DefaultMD5,
	}
}

func (c Config) EffectiveCollectInterval() int {
	if c.CollectInterval > 0 {
		return c.CollectInterval
	}
	if c.ConnectionMode == "auto" {
		return c.WSSReportInterval
	}
	return c.ReportInterval
}

func Validate(c Config) error {
	if strings.TrimSpace(c.ServerID) == "" {
		return errors.New("SERVER_ID is required")
	}
	if c.Secret == "" || strings.ContainsAny(c.Secret, "\r\n\x00") {
		return errors.New("SECRET is empty or contains a control character")
	}
	if err := ValidateWorkerURL(c.WorkerURL); err != nil {
		return err
	}
	if !inSet(c.CollectInterval, 0, 1, 2, 5, 10) {
		return fmt.Errorf("invalid collect_interval %d", c.CollectInterval)
	}
	if !inSet(c.ReportInterval, 30, 60, 120, 180) {
		return fmt.Errorf("invalid report_interval %d", c.ReportInterval)
	}
	if c.WSSReportInterval < 1 || c.WSSReportInterval > 5 {
		return fmt.Errorf("invalid wss_report_interval %d", c.WSSReportInterval)
	}
	if c.ResetDay < 0 || c.ResetDay > 31 {
		return fmt.Errorf("invalid reset_day %d", c.ResetDay)
	}
	if _, err := NormalizeConnectionMode(c.ConnectionMode); err != nil {
		return err
	}
	if _, err := NormalizePingMode(c.PingMode); err != nil {
		return err
	}
	if _, err := NormalizeInterface(c.Interface); err != nil {
		return err
	}
	if c.PingSource != "" && net.ParseIP(c.PingSource) == nil {
		return errors.New("ping_source must be an IP address")
	}
	if !ValidMD5(c.ConfigMD5) && c.ConfigMD5 != DefaultMD5 {
		return errors.New("CONFIG_MD5 must be none or 32 hexadecimal characters")
	}
	if !validUserAgent(c.UserAgent) {
		return errors.New("UA contains unsupported characters or is too long")
	}
	return nil
}

func ValidateWorkerURL(raw string) error {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return err
	}
	if u.Host == "" || u.User != nil || u.Fragment != "" {
		return errors.New("worker URL must have a host and no userinfo or fragment")
	}
	switch strings.ToLower(u.Scheme) {
	case "http", "https", "ws", "wss":
		return nil
	default:
		return errors.New("worker URL scheme must be http, https, ws, or wss")
	}
}

func NormalizeConnectionMode(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "auto", "wss", "websocket":
		return "auto", nil
	case "http", "post":
		return "http", nil
	default:
		return "", errors.New("connection_mode must be auto or http")
	}
}

func NormalizePingMode(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", "tcp":
		return "tcp", nil
	case "icmp":
		return "icmp", nil
	default:
		return "", errors.New("ping_mode must be tcp or icmp")
	}
}

func NormalizeInterface(raw string) (string, error) {
	parts := strings.Split(raw, ",")
	seen := make(map[string]bool, len(parts))
	out := make([]string, 0, len(parts))
	for _, part := range parts {
		name := strings.TrimSpace(part)
		if name == "" {
			continue
		}
		if len(name) > 64 || !interfacePattern.MatchString(name) {
			return "", fmt.Errorf("invalid interface %q", name)
		}
		if !seen[name] {
			seen[name] = true
			out = append(out, name)
		}
	}
	joined := strings.Join(out, ",")
	if len(joined) > 255 {
		return "", errors.New("interface list is too long")
	}
	return joined, nil
}

func Read(path string) (Config, error) {
	c := Default()
	f, err := os.Open(path)
	if err != nil {
		return c, err
	}
	defer f.Close()
	values := make(map[string]string)
	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		values[strings.TrimSpace(key)] = unquote(strings.TrimSpace(value))
	}
	if err := scanner.Err(); err != nil {
		return c, err
	}
	c.ServerID = values["SERVER_ID"]
	c.Secret = values["SECRET"]
	c.WorkerURL = values["WORKER_URL"]
	c.Name = values["NAME"]
	c.Instance = values["INSTANCE"]
	c.CollectInterval = intValue(values["COLLECT_INTERVAL"], c.CollectInterval)
	c.ReportInterval = intValue(values["REPORT_INTERVAL"], c.ReportInterval)
	c.WSSReportInterval = intValue(values["WSS_REPORT_INTERVAL"], c.WSSReportInterval)
	c.ResetDay = intValue(values["RESET_DAY"], c.ResetDay)
	c.ConnectionMode = values["CONNECTION_MODE"]
	c.PingMode = values["PING_MODE"]
	c.Interface = values["INTERFACE"]
	c.CTNode = values["CT_NODE"]
	c.CUNode = values["CU_NODE"]
	c.CMNode = values["CM_NODE"]
	c.BDNode = values["BD_NODE"]
	c.Node1 = values["NODE_1"]
	c.Node2 = values["NODE_2"]
	c.Node3 = values["NODE_3"]
	c.Node4 = values["NODE_4"]
	c.PingSource = values["PING_SOURCE"]
	c.UserAgent = values["UA"]
	c.ConfigMD5 = values["CONFIG_MD5"]
	c.Debug = values["DEBUG"] == "1"
	if c.UserAgent == "" {
		c.UserAgent = Default().UserAgent
	}
	if c.ConfigMD5 == "" {
		c.ConfigMD5 = DefaultMD5
	}
	c.ConnectionMode, err = NormalizeConnectionMode(c.ConnectionMode)
	if err != nil {
		return c, err
	}
	c.PingMode, err = NormalizePingMode(c.PingMode)
	if err != nil {
		return c, err
	}
	c.Interface, err = NormalizeInterface(c.Interface)
	if err != nil {
		return c, err
	}
	c.ConfigMD5 = strings.ToLower(c.ConfigMD5)
	return c, Validate(c)
}

func Write(path string, c Config) error {
	if err := Validate(c); err != nil {
		return err
	}
	var b bytes.Buffer
	write := func(key, value string) {
		fmt.Fprintf(&b, "%s=%s\n", key, quote(value))
	}
	write("SERVER_ID", c.ServerID)
	write("SECRET", c.Secret)
	write("WORKER_URL", c.WorkerURL)
	write("NAME", c.Name)
	write("INSTANCE", c.Instance)
	write("COLLECT_INTERVAL", strconv.Itoa(c.CollectInterval))
	write("REPORT_INTERVAL", strconv.Itoa(c.ReportInterval))
	write("WSS_REPORT_INTERVAL", strconv.Itoa(c.WSSReportInterval))
	write("RESET_DAY", strconv.Itoa(c.ResetDay))
	write("CONNECTION_MODE", c.ConnectionMode)
	write("PING_MODE", c.PingMode)
	write("INTERFACE", c.Interface)
	write("CT_NODE", c.CTNode)
	write("CU_NODE", c.CUNode)
	write("CM_NODE", c.CMNode)
	write("BD_NODE", c.BDNode)
	write("NODE_1", c.Node1)
	write("NODE_2", c.Node2)
	write("NODE_3", c.Node3)
	write("NODE_4", c.Node4)
	write("PING_SOURCE", c.PingSource)
	write("UA", c.UserAgent)
	write("CONFIG_MD5", c.ConfigMD5)
	if c.Debug {
		write("DEBUG", "1")
	} else {
		write("DEBUG", "0")
	}
	return writeFileAtomic(path, b.Bytes())
}

func ApplyRemote(current Config, body []byte, headerMD5 string) (Config, error) {
	if len(body) == 0 || len(body) > 4096 {
		return current, errors.New("config body is empty or too large")
	}
	values, err := url.ParseQuery(strings.TrimSpace(string(body)))
	if err != nil {
		return current, err
	}
	allowed := map[string]bool{
		"collect_interval": true, "report_interval": true, "wss_report_interval": true,
		"reset_day": true, "schema_version": true, "connection_mode": true,
		"ping_mode": true, "interface": true, "custom_ct": true, "custom_cu": true,
		"custom_cm": true, "custom_bd": true, "node_1": true, "node_2": true,
		"node_3": true, "node_4": true, "rx_correction": true, "tx_correction": true,
	}
	for key := range values {
		if !allowed[key] {
			return current, fmt.Errorf("unknown config field %s", key)
		}
	}
	for _, key := range []string{"collect_interval", "report_interval", "wss_report_interval", "reset_day", "schema_version"} {
		if !values.Has(key) {
			return current, fmt.Errorf("missing config field %s", key)
		}
	}
	if values.Get("schema_version") != SchemaVersion {
		return current, fmt.Errorf("schema_version must be %s", SchemaVersion)
	}
	md5Value := strings.ToLower(strings.TrimSpace(headerMD5))
	if !ValidMD5(md5Value) {
		return current, errors.New("X-Agent-Config-Md5 is missing or invalid")
	}
	sum := md5.Sum(body)
	if hex.EncodeToString(sum[:]) != md5Value {
		return current, errors.New("X-Agent-Config-Md5 does not match the config body")
	}

	next := current
	next.ConfigMD5 = md5Value
	next.CollectInterval = intValue(values.Get("collect_interval"), -1)
	next.ReportInterval = intValue(values.Get("report_interval"), -1)
	next.WSSReportInterval = intValue(values.Get("wss_report_interval"), -1)
	next.ResetDay = intValue(values.Get("reset_day"), -1)
	if !inSet(next.CollectInterval, 0, 1, 2, 5, 10) {
		return current, fmt.Errorf("invalid collect_interval %d", next.CollectInterval)
	}
	if !inSet(next.ReportInterval, 30, 60, 120, 180) {
		return current, fmt.Errorf("invalid report_interval %d", next.ReportInterval)
	}
	if next.WSSReportInterval < 1 || next.WSSReportInterval > 5 {
		return current, fmt.Errorf("invalid wss_report_interval %d", next.WSSReportInterval)
	}
	if next.ResetDay < 0 || next.ResetDay > 31 {
		return current, fmt.Errorf("invalid reset_day %d", next.ResetDay)
	}
	next.ConnectionMode, err = NormalizeConnectionMode(values.Get("connection_mode"))
	if err != nil {
		return current, err
	}
	next.PingMode, err = NormalizePingMode(values.Get("ping_mode"))
	if err != nil {
		return current, err
	}
	next.Interface, err = NormalizeInterface(values.Get("interface"))
	if err != nil {
		return current, err
	}
	next.CTNode = values.Get("custom_ct")
	next.CUNode = values.Get("custom_cu")
	next.CMNode = values.Get("custom_cm")
	next.BDNode = values.Get("custom_bd")
	next.Node1 = values.Get("node_1")
	next.Node2 = values.Get("node_2")
	next.Node3 = values.Get("node_3")
	next.Node4 = values.Get("node_4")
	next.PendingRXCorrection = nil
	next.PendingTXCorrection = nil
	if values.Has("rx_correction") {
		value, err := correction(values.Get("rx_correction"))
		if err != nil {
			return current, fmt.Errorf("rx_correction: %w", err)
		}
		next.PendingRXCorrection = &value
	}
	if values.Has("tx_correction") {
		value, err := correction(values.Get("tx_correction"))
		if err != nil {
			return current, fmt.Errorf("tx_correction: %w", err)
		}
		next.PendingTXCorrection = &value
	}
	return next, nil
}

func ValidMD5(value string) bool {
	if len(value) != 32 {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil
}

func correction(raw string) (float64, error) {
	value, err := strconv.ParseFloat(strings.TrimSpace(raw), 64)
	if err != nil || value < 0 || value > 1_000_000 {
		return 0, errors.New("must be a number between 0 and 1000000")
	}
	return value, nil
}

func inSet(value int, allowed ...int) bool {
	for _, item := range allowed {
		if value == item {
			return true
		}
	}
	return false
}

func intValue(raw string, fallback int) int {
	value, err := strconv.Atoi(strings.TrimSpace(raw))
	if err != nil {
		return fallback
	}
	return value
}

func validUserAgent(value string) bool {
	if value == "" || len(value) > 100 {
		return false
	}
	const allowed = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 _.-/,:;()+=@#*?~"
	for i := range len(value) {
		if !strings.ContainsRune(allowed, rune(value[i])) {
			return false
		}
	}
	return true
}

func quote(value string) string {
	value = strings.ReplaceAll(value, `\`, `\\`)
	return `"` + strings.ReplaceAll(value, `"`, `\"`) + `"`
}

func unquote(value string) string {
	if len(value) >= 2 && value[0] == '"' && value[len(value)-1] == '"' {
		value = value[1 : len(value)-1]
		value = strings.ReplaceAll(value, `\"`, `"`)
		value = strings.ReplaceAll(value, `\\`, `\`)
	}
	return value
}

func writeFileAtomic(path string, data []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	f, err := os.CreateTemp(filepath.Dir(path), ".config-*")
	if err != nil {
		return err
	}
	tmp := f.Name()
	defer os.Remove(tmp)
	if err := f.Chmod(0o600); err != nil {
		f.Close()
		return err
	}
	if _, err := f.Write(data); err != nil {
		f.Close()
		return err
	}
	if err := f.Sync(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
