package cli

import "testing"

func TestCanonicalFlag(t *testing.T) {
	for input, want := range map[string]string{
		"collect": "collect_interval", "iface": "interface", "interfaces": "interface",
		"connection-mode": "connection_mode", "ping-mode": "ping_mode", "bgp": "bd", "id": "id",
	} {
		if got := canonicalFlag(input); got != want {
			t.Fatalf("canonicalFlag(%q) = %q, want %q", input, got, want)
		}
	}
}

func TestBinaryValue(t *testing.T) {
	for _, input := range []string{"", "0"} {
		if value, err := binaryValue(input); err != nil || value {
			t.Fatalf("binaryValue(%q) = %v, %v", input, value, err)
		}
	}
	if value, err := binaryValue("1"); err != nil || !value {
		t.Fatalf("binaryValue(1) = %v, %v", value, err)
	}
	if _, err := binaryValue("yes"); err == nil {
		t.Fatal("expected invalid binary value to fail")
	}
}
