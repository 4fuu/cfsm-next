package install

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/4fuu/cfsm-next/agent/internal/agent"
	"github.com/4fuu/cfsm-next/agent/internal/config"
	"github.com/4fuu/cfsm-next/agent/internal/metrics"
)

type Options struct {
	Config         config.Config
	Explicit       map[string]bool
	RXCorrectionGB string
	TXCorrectionGB string
	AutoUpdate     string
}

type Paths struct {
	Instance    string
	ServiceName string
	Binary      string
	ConfigDir   string
	Config      string
	Traffic     string
	PID         string
	Log         string
	ServiceFile string
	UserMode    bool
}

var instancePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,31}$`)

func PathsFor(instance string) (Paths, error) {
	instance = strings.ToLower(strings.TrimSpace(instance))
	if instance != "" && !instancePattern.MatchString(instance) {
		return Paths{}, errors.New("instance must be 1-32 lowercase letters, digits, underscores, or hyphens")
	}
	service := "cfsm-agent"
	if instance != "" {
		service += "-" + instance
	}
	userMode := os.Geteuid() != 0
	if userMode {
		home, err := os.UserHomeDir()
		if err != nil {
			return Paths{}, err
		}
		dir := filepath.Join(home, "."+service)
		return Paths{
			Instance: instance, ServiceName: service, Binary: filepath.Join(dir, "bin", service),
			ConfigDir: dir, Config: filepath.Join(dir, "config.conf"), Traffic: filepath.Join(dir, "traffic.dat"),
			PID: filepath.Join(dir, service+".pid"), Log: filepath.Join(dir, service+".log"),
			ServiceFile: filepath.Join(home, ".config", "systemd", "user", service+".service"), UserMode: true,
		}, nil
	}
	dir := filepath.Join("/etc", service)
	return Paths{
		Instance: instance, ServiceName: service, Binary: filepath.Join("/usr/local/bin", service),
		ConfigDir: dir, Config: filepath.Join(dir, "config.conf"), Traffic: filepath.Join(dir, "traffic.dat"),
		PID: filepath.Join("/run", service+".pid"), Log: filepath.Join("/var/log", service+".log"),
		ServiceFile: filepath.Join("/etc/systemd/system", service+".service"),
	}, nil
}

func Install(options Options) error {
	paths, err := PathsFor(options.Config.Instance)
	if err != nil {
		return err
	}
	merged, err := mergeExisting(paths.Config, options)
	if err != nil {
		return err
	}
	merged.Instance = paths.Instance
	if options.AutoUpdate == "1" {
		return errors.New("automatic updates are not supported because this agent only contacts the configured worker and probe targets")
	}
	if err := config.Validate(merged); err != nil {
		return err
	}
	var rxCorrection, txCorrection *float64
	if strings.TrimSpace(options.RXCorrectionGB) != "" {
		value, err := parseCorrection(options.RXCorrectionGB)
		if err != nil {
			return fmt.Errorf("rx_correction: %w", err)
		}
		rxCorrection = &value
	}
	if strings.TrimSpace(options.TXCorrectionGB) != "" {
		value, err := parseCorrection(options.TXCorrectionGB)
		if err != nil {
			return fmt.Errorf("tx_correction: %w", err)
		}
		txCorrection = &value
	}
	var rx, tx uint64
	if rxCorrection != nil || txCorrection != nil {
		rx, tx, err = metrics.ReadNetworkCounters(merged.Interface)
		if err != nil {
			return fmt.Errorf("read network counters: %w", err)
		}
	}
	stopService(paths)
	if err := copySelf(paths.Binary); err != nil {
		return fmt.Errorf("install binary: %w", err)
	}
	if err := config.Write(paths.Config, merged); err != nil {
		return fmt.Errorf("write config: %w", err)
	}
	if rxCorrection != nil || txCorrection != nil {
		if err := agent.CorrectTraffic(paths.Traffic, time.Now(), rx, tx, merged.Interface, rxCorrection, txCorrection); err != nil {
			return fmt.Errorf("write traffic correction: %w", err)
		}
	}
	if err := writeService(paths, merged.Debug); err != nil {
		return err
	}
	if err := startService(paths, merged.Debug); err != nil {
		return err
	}
	fmt.Printf("[INFO] installed %s\n", paths.ServiceName)
	fmt.Printf("[INFO] binary: %s\n", paths.Binary)
	fmt.Printf("[INFO] config: %s\n", paths.Config)
	fmt.Printf("[INFO] service: %s\n", serviceSystem(paths))
	return nil
}

func Uninstall(instance string) error {
	paths, err := PathsFor(instance)
	if err != nil {
		return err
	}
	stopService(paths)
	removeService(paths)
	_ = os.Remove(paths.Binary)
	_ = os.Remove(paths.PID)
	_ = os.Remove(paths.Log)
	if err := os.RemoveAll(paths.ConfigDir); err != nil {
		return err
	}
	fmt.Printf("[INFO] uninstalled %s\n", paths.ServiceName)
	return nil
}

func mergeExisting(path string, options Options) (config.Config, error) {
	existing, err := config.Read(path)
	if err == nil {
		applyExplicit(&existing, options.Config, options.Explicit)
		return existing, nil
	}
	if !os.IsNotExist(err) {
		return config.Config{}, err
	}
	if options.Config.Secret == "" || options.Config.WorkerURL == "" {
		return config.Config{}, errors.New("first install requires -secret and -url")
	}
	return options.Config, nil
}

func applyExplicit(dst *config.Config, src config.Config, explicit map[string]bool) {
	for name := range explicit {
		switch name {
		case "id":
			dst.ServerID = src.ServerID
		case "name":
			dst.Name = src.Name
		case "secret":
			dst.Secret = src.Secret
		case "url":
			dst.WorkerURL = src.WorkerURL
		case "interval":
			dst.ReportInterval = src.ReportInterval
		case "collect_interval":
			dst.CollectInterval = src.CollectInterval
		case "wss_report_interval":
			dst.WSSReportInterval = src.WSSReportInterval
		case "reset_day":
			dst.ResetDay = src.ResetDay
		case "connection_mode":
			dst.ConnectionMode = src.ConnectionMode
		case "ping_mode":
			dst.PingMode = src.PingMode
		case "interface":
			dst.Interface = src.Interface
		case "ct":
			dst.CTNode = src.CTNode
		case "cu":
			dst.CUNode = src.CUNode
		case "cm":
			dst.CMNode = src.CMNode
		case "bd":
			dst.BDNode = src.BDNode
		case "node_1":
			dst.Node1 = src.Node1
		case "node_2":
			dst.Node2 = src.Node2
		case "node_3":
			dst.Node3 = src.Node3
		case "node_4":
			dst.Node4 = src.Node4
		case "ping_source":
			dst.PingSource = src.PingSource
		case "ua":
			dst.UserAgent = src.UserAgent
		case "debug":
			dst.Debug = src.Debug
		}
	}
}

func parseCorrection(raw string) (float64, error) {
	value, err := strconv.ParseFloat(strings.TrimSpace(raw), 64)
	if err != nil || value < 0 || value > 1_000_000 {
		return 0, errors.New("must be a number between 0 and 1000000")
	}
	return value, nil
}

func copySelf(destination string) error {
	source, err := os.Executable()
	if err != nil {
		return err
	}
	source, _ = filepath.EvalSymlinks(source)
	destination, _ = filepath.Abs(destination)
	if source == destination {
		return os.Chmod(destination, 0o755)
	}
	if err := os.MkdirAll(filepath.Dir(destination), 0o755); err != nil {
		return err
	}
	in, err := os.Open(source)
	if err != nil {
		return err
	}
	defer in.Close()
	tmp := destination + ".tmp"
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
	if err != nil {
		return err
	}
	_, copyErr := io.Copy(out, in)
	closeErr := out.Close()
	if copyErr != nil {
		return copyErr
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(tmp, destination)
}

func serviceSystem(paths Paths) string {
	if paths.UserMode {
		if commandAvailable("systemctl") && commandSucceeds("systemctl", "--user", "show-environment") {
			return "systemd-user"
		}
		return "background"
	}
	if commandAvailable("systemctl") && fileExists("/run/systemd/system") {
		return "systemd"
	}
	if commandAvailable("rc-service") || fileExists("/sbin/openrc-run") {
		return "openrc"
	}
	return "background"
}

func writeService(paths Paths, debug bool) error {
	switch serviceSystem(paths) {
	case "systemd", "systemd-user":
		return writeFile(paths.ServiceFile, []byte(renderSystemd(paths, debug)), 0o644)
	case "openrc":
		return writeFile(filepath.Join("/etc/init.d", paths.ServiceName), []byte(renderOpenRC(paths, debug)), 0o755)
	default:
		return os.MkdirAll(filepath.Dir(paths.Log), 0o755)
	}
}

func renderSystemd(paths Paths, debug bool) string {
	debugValue := "0"
	if debug {
		debugValue = "1"
	}
	userLine := ""
	if !paths.UserMode {
		userLine = "User=root\nGroup=root\n"
	}
	return fmt.Sprintf(`[Unit]
Description=CF Server Monitor Agent
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
%sExecStart=%s run -config=%s -debug=%s
Restart=on-failure
RestartSec=5
Nice=19
IOSchedulingClass=idle
StandardOutput=journal
StandardError=journal
SyslogIdentifier=%s

[Install]
WantedBy=%s
`, userLine, systemdQuote(paths.Binary), systemdQuote(paths.Config), debugValue, paths.ServiceName, map[bool]string{true: "default.target", false: "multi-user.target"}[paths.UserMode])
}

func renderOpenRC(paths Paths, debug bool) string {
	debugValue := "0"
	if debug {
		debugValue = "1"
	}
	return fmt.Sprintf(`#!/sbin/openrc-run

name="CF Server Monitor Agent"
description="CF Server Monitor Agent"
command=%s
command_args="run -config=%s -debug=%s"
pidfile="%s"
retry="SIGTERM/30"
supervisor=supervise-daemon
output_log="%s"
error_log="%s"

depend() {
    need net
    after network
}
`, systemdQuote(paths.Binary), systemdQuote(paths.Config), debugValue, paths.PID, paths.Log, paths.Log)
}

func startService(paths Paths, debug bool) error {
	switch serviceSystem(paths) {
	case "systemd":
		if err := runCommand("systemctl", "daemon-reload"); err != nil {
			return err
		}
		_ = runCommand("systemctl", "enable", paths.ServiceName+".service")
		return runCommand("systemctl", "restart", paths.ServiceName+".service")
	case "systemd-user":
		if err := runCommand("systemctl", "--user", "daemon-reload"); err != nil {
			return err
		}
		_ = runCommand("systemctl", "--user", "enable", paths.ServiceName+".service")
		return runCommand("systemctl", "--user", "restart", paths.ServiceName+".service")
	case "openrc":
		_ = runCommand("rc-update", "add", paths.ServiceName, "default")
		return runCommand("rc-service", paths.ServiceName, "restart")
	default:
		return startDetached(paths, debug)
	}
}

func stopService(paths Paths) {
	switch serviceSystem(paths) {
	case "systemd":
		_ = runCommand("systemctl", "stop", paths.ServiceName+".service")
		_ = runCommand("systemctl", "disable", paths.ServiceName+".service")
	case "systemd-user":
		_ = runCommand("systemctl", "--user", "stop", paths.ServiceName+".service")
		_ = runCommand("systemctl", "--user", "disable", paths.ServiceName+".service")
	case "openrc":
		_ = runCommand("rc-service", paths.ServiceName, "stop")
		_ = runCommand("rc-update", "del", paths.ServiceName, "default")
	default:
		stopDetached(paths.PID)
	}
}

func removeService(paths Paths) {
	switch serviceSystem(paths) {
	case "systemd", "systemd-user":
		_ = os.Remove(paths.ServiceFile)
		if paths.UserMode {
			_ = runCommand("systemctl", "--user", "daemon-reload")
		} else {
			_ = runCommand("systemctl", "daemon-reload")
		}
	case "openrc":
		_ = os.Remove(filepath.Join("/etc/init.d", paths.ServiceName))
	}
}

func startDetached(paths Paths, debug bool) error {
	if err := os.MkdirAll(filepath.Dir(paths.Log), 0o755); err != nil {
		return err
	}
	log, err := os.OpenFile(paths.Log, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	defer log.Close()
	debugValue := "0"
	if debug {
		debugValue = "1"
	}
	command := exec.Command(paths.Binary, "run", "-config="+paths.Config, "-debug="+debugValue)
	command.Stdout, command.Stderr = log, log
	command.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := command.Start(); err != nil {
		return err
	}
	if err := os.WriteFile(paths.PID, []byte(strconv.Itoa(command.Process.Pid)+"\n"), 0o644); err != nil {
		_ = command.Process.Release()
		return err
	}
	return command.Process.Release()
}

func stopDetached(path string) {
	data, err := os.ReadFile(path)
	if err != nil {
		return
	}
	pid, err := strconv.Atoi(strings.TrimSpace(string(data)))
	if err != nil || pid <= 1 {
		return
	}
	process, err := os.FindProcess(pid)
	if err == nil {
		_ = process.Signal(syscall.SIGTERM)
	}
	_ = os.Remove(path)
}

func systemdQuote(value string) string {
	return `"` + strings.NewReplacer(`\`, `\\`, `"`, `\"`).Replace(value) + `"`
}

func writeFile(path string, data []byte, mode os.FileMode) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return os.WriteFile(path, data, mode)
}

func runCommand(name string, args ...string) error {
	command := exec.Command(name, args...)
	command.Stdout, command.Stderr = os.Stderr, os.Stderr
	return command.Run()
}

func commandSucceeds(name string, args ...string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	return exec.CommandContext(ctx, name, args...).Run() == nil
}

func commandAvailable(name string) bool {
	_, err := exec.LookPath(name)
	return err == nil
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}
