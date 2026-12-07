package report

import (
	"net/url"
	"testing"
)

func TestWebsocketDialAddress(t *testing.T) {
	cases := []struct {
		raw  string
		want string
	}{
		{raw: "wss://status.example/update", want: "status.example:443"},
		{raw: "ws://status.example/update", want: "status.example:80"},
		{raw: "wss://status.example:8443/update", want: "status.example:8443"},
		{raw: "wss://[2001:db8::1]/update", want: "[2001:db8::1]:443"},
	}
	for _, tc := range cases {
		t.Run(tc.raw, func(t *testing.T) {
			u, err := url.Parse(tc.raw)
			if err != nil {
				t.Fatal(err)
			}
			if got := websocketDialAddress(u); got != tc.want {
				t.Fatalf("websocketDialAddress() = %q, want %q", got, tc.want)
			}
		})
	}
}
