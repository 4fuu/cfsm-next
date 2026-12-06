package cli

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/signal"
	"strings"
	"syscall"

	"github.com/4fuu/cfsm-next/agent/internal/agent"
	"github.com/4fuu/cfsm-next/agent/internal/config"
	"github.com/4fuu/cfsm-next/agent/internal/install"
)

func Execute(args []string, version string) error {
	if len(args) == 0 {
		args = []string{"install"}
	}
	switch args[0] {
	case "install":
		return installCommand(args[1:])
	case "run", "start-foreground":
		return runCommand(args[1:], version)
	case "uninstall", "remove", "delete", "purge":
		return uninstallCommand(args[1:])
	case "version", "-v", "--version":
		fmt.Printf("cfsm-agent %s\n", version)
		return nil
	case "help", "-h", "--help":
		printUsage(os.Stdout)
		return nil
	default:
		return fmt.Errorf("unknown command %q", args[0])
	}
}

func installCommand(args []string) error {
	cfg := config.Default()
	options := install.Options{Config: cfg}
	flags := flag.NewFlagSet("install", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	flags.StringVar(&options.Config.ServerID, "id", "", "")
	flags.StringVar(&options.Config.Instance, "instance", "", "")
	flags.StringVar(&options.Config.Name, "name", "", "")
	flags.StringVar(&options.Config.Secret, "secret", "", "")
	flags.StringVar(&options.Config.WorkerURL, "url", "", "")
	flags.IntVar(&options.Config.ReportInterval, "interval", cfg.ReportInterval, "")
	flags.IntVar(&options.Config.CollectInterval, "collect_interval", cfg.CollectInterval, "")
	flags.IntVar(&options.Config.CollectInterval, "collect", cfg.CollectInterval, "")
	flags.IntVar(&options.Config.WSSReportInterval, "wss_report_interval", cfg.WSSReportInterval, "")
	flags.StringVar(&options.Config.CTNode, "ct", "", "")
	flags.StringVar(&options.Config.CUNode, "cu", "", "")
	flags.StringVar(&options.Config.CMNode, "cm", "", "")
	flags.StringVar(&options.Config.BDNode, "bd", "", "")
	flags.StringVar(&options.Config.BDNode, "bgp", "", "")
	flags.StringVar(&options.Config.Node1, "node_1", "", "")
	flags.StringVar(&options.Config.Node2, "node_2", "", "")
	flags.StringVar(&options.Config.Node3, "node_3", "", "")
	flags.StringVar(&options.Config.Node4, "node_4", "", "")
	flags.StringVar(&options.Config.Interface, "interface", "", "")
	flags.StringVar(&options.Config.Interface, "interfaces", "", "")
	flags.StringVar(&options.Config.Interface, "iface", "", "")
	flags.IntVar(&options.Config.ResetDay, "reset_day", cfg.ResetDay, "")
	flags.StringVar(&options.Config.ConnectionMode, "connection_mode", cfg.ConnectionMode, "")
	flags.StringVar(&options.Config.ConnectionMode, "connection-mode", cfg.ConnectionMode, "")
	flags.StringVar(&options.Config.PingMode, "ping_mode", cfg.PingMode, "")
	flags.StringVar(&options.Config.PingMode, "ping-mode", cfg.PingMode, "")
	flags.StringVar(&options.Config.PingSource, "ping_source", "", "")
	flags.StringVar(&options.Config.PingSource, "ping-source", "", "")
	flags.StringVar(&options.Config.UserAgent, "ua", cfg.UserAgent, "")
	flags.StringVar(&options.AutoUpdate, "auto_update", "", "")
	flags.StringVar(&options.AutoUpdate, "auto-update", "", "")
	flags.StringVar(&options.RXCorrectionGB, "rx_correction", "", "")
	flags.StringVar(&options.TXCorrectionGB, "tx_correction", "", "")
	debug := ""
	flags.StringVar(&debug, "debug", "", "")
	var installVersion, installProxy string
	flags.StringVar(&installVersion, "install-version", "", "")
	flags.StringVar(&installProxy, "install-ghproxy", "", "")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return fmt.Errorf("unexpected install arguments: %s", strings.Join(flags.Args(), " "))
	}
	options.Explicit = make(map[string]bool)
	flags.Visit(func(f *flag.Flag) {
		options.Explicit[canonicalFlag(f.Name)] = true
	})
	var err error
	options.Config.Debug, err = binaryValue(debug)
	if err != nil {
		return fmt.Errorf("debug: %w", err)
	}
	if options.AutoUpdate != "" && options.AutoUpdate != "0" && options.AutoUpdate != "1" {
		return errors.New("auto_update must be 0 or 1")
	}
	return install.Install(options)
}

func runCommand(args []string, version string) error {
	flags := flag.NewFlagSet("run", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	configPath := ""
	instance := ""
	debug := "0"
	flags.StringVar(&configPath, "config", "", "")
	flags.StringVar(&instance, "instance", "", "")
	flags.StringVar(&debug, "debug", "0", "")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if flags.NArg() != 0 {
		return fmt.Errorf("unexpected run arguments: %s", strings.Join(flags.Args(), " "))
	}
	debugValue, err := binaryValue(debug)
	if err != nil {
		return fmt.Errorf("debug: %w", err)
	}
	if configPath == "" {
		paths, err := install.PathsFor(instance)
		if err != nil {
			return err
		}
		configPath = paths.Config
	}
	level := slog.LevelInfo
	if debugValue {
		level = slog.LevelDebug
	}
	logger := slog.New(slog.NewTextHandler(os.Stderr, &slog.HandlerOptions{Level: level}))
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return agent.Run(ctx, agent.Options{ConfigPath: configPath, Version: version, Logger: logger})
}

func uninstallCommand(args []string) error {
	flags := flag.NewFlagSet("uninstall", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	instance := ""
	all := false
	var installVersion, installProxy string
	flags.StringVar(&instance, "instance", "", "")
	flags.BoolVar(&all, "all", false, "")
	flags.StringVar(&installVersion, "install-version", "", "")
	flags.StringVar(&installProxy, "install-ghproxy", "", "")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if all {
		return errors.New("--all is not supported; uninstall each -instance separately")
	}
	return install.Uninstall(instance)
}

func canonicalFlag(name string) string {
	name = strings.ReplaceAll(name, "-", "_")
	switch name {
	case "collect":
		return "collect_interval"
	case "interfaces", "iface":
		return "interface"
	case "bgp":
		return "bd"
	default:
		return name
	}
}

func binaryValue(raw string) (bool, error) {
	switch strings.TrimSpace(raw) {
	case "", "0":
		return false, nil
	case "1":
		return true, nil
	default:
		return false, errors.New("must be 0 or 1")
	}
}

func printUsage(writer io.Writer) {
	fmt.Fprintln(writer, "Usage:")
	fmt.Fprintln(writer, "  cfsm-agent install -id=SERVER_ID -secret=SECRET -url=WORKER_URL [options]")
	fmt.Fprintln(writer, "  cfsm-agent run [-config=PATH] [-debug=0|1]")
	fmt.Fprintln(writer, "  cfsm-agent uninstall [-instance=NAME]")
	fmt.Fprintln(writer, "")
	fmt.Fprintln(writer, "Install options:")
	fmt.Fprintln(writer, "  -instance=NAME           isolated service and config name")
	fmt.Fprintln(writer, "  -interval=N              report interval: 30, 60, 120, 180")
	fmt.Fprintln(writer, "  -collect_interval=N      sample interval: 0, 1, 2, 5, 10")
	fmt.Fprintln(writer, "  -wss_report_interval=N   WebSocket interval: 1-5")
	fmt.Fprintln(writer, "  -ct/-cu/-cm/-bd=HOST     latency targets, optionally host:port")
	fmt.Fprintln(writer, "  -node_1..4=HOST          additional latency targets")
	fmt.Fprintln(writer, "  -interface=IFACES        comma-separated interface names or globs")
	fmt.Fprintln(writer, "  -reset_day=N             monthly reset day: 0-31")
	fmt.Fprintln(writer, "  -connection_mode=MODE    auto or http")
	fmt.Fprintln(writer, "  -ping_mode=MODE          tcp or icmp")
	fmt.Fprintln(writer, "  -ping_source=IP          local probe source address")
	fmt.Fprintln(writer, "  -rx_correction/-tx_correction=GB")
	fmt.Fprintln(writer, "  -auto_update=0           updates are disabled by design")
}
