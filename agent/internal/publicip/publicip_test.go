package publicip

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestExtractAddresses(t *testing.T) {
	cases := []struct {
		body string
		v6   bool
		want string
	}{
		{"ip=203.0.113.5\n", false, "203.0.113.5"},
		{"ip=2001:db8::5\n", true, "2001:db8::5"},
		{`{"ip":"203.0.113.6"}`, false, "203.0.113.6"},
		{"ip=203.0.113.5\n", true, ""},
	}
	for _, tc := range cases {
		if got := extract(tc.body, tc.v6); got != tc.want {
			t.Fatalf("extract(%q, %v) = %q, want %q", tc.body, tc.v6, got, tc.want)
		}
	}
}

func TestLookupUsesOnlyWorkerTrace(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/cdn-cgi/trace" {
			t.Errorf("path = %q", r.URL.Path)
		}
		_, _ = w.Write([]byte("ip=203.0.113.5\n"))
	}))
	defer server.Close()
	if got := Lookup(context.Background(), server.URL+"/update", "tcp4"); got != "203.0.113.5" {
		t.Fatalf("Lookup = %q", got)
	}
}
