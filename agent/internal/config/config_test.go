package config

import (
	"crypto/md5"
	"encoding/hex"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testConfig() Config {
	c := Default()
	c.ServerID = "server-1"
	c.Secret = "test-secret"
	c.WorkerURL = "http://127.0.0.1:8080/update"
	return c
}

func remoteBody() string {
	return "collect_interval=2&report_interval=60&wss_report_interval=2&reset_day=1&schema_version=7&interface=eth0&connection_mode=auto&ping_mode=tcp&custom_ct=ct.example:80&custom_cu=&custom_cm=&custom_bd=&node_1=&node_2=&node_3=&node_4="
}

func remoteMD5(body string) string {
	sum := md5.Sum([]byte(body))
	return hex.EncodeToString(sum[:])
}

func TestApplyRemoteConfig(t *testing.T) {
	current := testConfig()
	body := remoteBody()
	next, err := ApplyRemote(current, []byte(body), remoteMD5(body))
	if err != nil {
		t.Fatal(err)
	}
	if next.ConfigMD5 != remoteMD5(body) || next.CollectInterval != 2 || next.Interface != "eth0" || next.CTNode != "ct.example:80" {
		t.Fatalf("unexpected config: %+v", next)
	}
	if current.ConfigMD5 != DefaultMD5 || current.CollectInterval != 0 {
		t.Fatalf("input config was mutated: %+v", current)
	}
}

func TestApplyRemoteRejectsInvalidValues(t *testing.T) {
	current := testConfig()
	cases := []struct {
		name string
		old  string
		new  string
	}{
		{"collect", "collect_interval=2", "collect_interval=3"},
		{"report", "report_interval=60", "report_interval=45"},
		{"wss low", "wss_report_interval=2", "wss_report_interval=0"},
		{"wss high", "wss_report_interval=2", "wss_report_interval=6"},
		{"reset low", "reset_day=1", "reset_day=-1"},
		{"reset high", "reset_day=1", "reset_day=32"},
		{"schema", "schema_version=7", "schema_version=6"},
		{"unknown", "ping_mode=tcp", "surprise=1"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			body := strings.Replace(remoteBody(), tc.old, tc.new, 1)
			if _, err := ApplyRemote(current, []byte(body), remoteMD5(body)); err == nil {
				t.Fatal("expected invalid config to be rejected")
			}
		})
	}
}

func TestApplyRemoteVerifiesMD5(t *testing.T) {
	body := remoteBody()
	for _, header := range []string{"", "xyz", strings.Repeat("0", 32)} {
		if _, err := ApplyRemote(testConfig(), []byte(body), header); err == nil {
			t.Fatalf("expected MD5 %q to be rejected", header)
		}
	}
}

func TestConfigRoundTripAndPermissions(t *testing.T) {
	path := filepath.Join(t.TempDir(), "config.conf")
	c := testConfig()
	c.Secret = `quote"and\slash`
	c.CTNode = "ct.example:443"
	if err := Write(path, c); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Mode().Perm() != 0o600 {
		t.Fatalf("mode = %o, want 600", info.Mode().Perm())
	}
	got, err := Read(path)
	if err != nil {
		t.Fatal(err)
	}
	if got.Secret != c.Secret || got.CTNode != c.CTNode || got.WSSReportInterval != 2 {
		t.Fatalf("round trip mismatch: %+v", got)
	}
}
