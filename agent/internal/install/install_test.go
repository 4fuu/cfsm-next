package install

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/4fuu/cfsm-next/agent/internal/config"
)

func TestServiceRendering(t *testing.T) {
	paths := Paths{ServiceName: "cfsm-agent", Binary: "/usr/local/bin/cfsm-agent", Config: "/etc/cfsm-agent/config.conf", PID: "/run/cfsm-agent.pid", Log: "/var/log/cfsm-agent.log"}
	systemd := renderSystemd(paths, true)
	for _, want := range []string{"ExecStart=\"/usr/local/bin/cfsm-agent\" run -config=\"/etc/cfsm-agent/config.conf\" -debug=1", "Restart=on-failure", "Nice=19", "WantedBy=multi-user.target"} {
		if !strings.Contains(systemd, want) {
			t.Fatalf("systemd unit missing %q:\n%s", want, systemd)
		}
	}
	openrc := renderOpenRC(paths, false)
	for _, want := range []string{"#!/sbin/openrc-run", "supervisor=supervise-daemon", "command_args=\"run -config=\"/etc/cfsm-agent/config.conf\" -debug=0\"", "need net"} {
		if !strings.Contains(openrc, want) {
			t.Fatalf("OpenRC script missing %q:\n%s", want, openrc)
		}
	}
}

func TestMergeExistingConfig(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.conf")
	existing := config.Default()
	existing.ServerID = "server-1"
	existing.Secret = "keep-me"
	existing.WorkerURL = "https://worker.example/update"
	existing.ReportInterval = 120
	if err := config.Write(path, existing); err != nil {
		t.Fatal(err)
	}
	override := config.Default()
	override.ReportInterval = 60
	override.Interface = "eth1"
	merged, err := mergeExisting(path, Options{Config: override, Explicit: map[string]bool{"interval": true}})
	if err != nil {
		t.Fatal(err)
	}
	if merged.Secret != "keep-me" || merged.ReportInterval != 60 || merged.Interface != "" {
		t.Fatalf("unexpected merged config: %+v", merged)
	}
}

func TestPathsRejectInvalidInstance(t *testing.T) {
	for _, instance := range []string{"../escape", "Bad Name", "-start"} {
		if _, err := PathsFor(instance); err == nil {
			t.Fatalf("PathsFor(%q) should fail", instance)
		}
	}
}
