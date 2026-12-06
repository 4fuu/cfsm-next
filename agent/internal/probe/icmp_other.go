//go:build !linux

package probe

import (
	"context"
	"errors"
)

func icmpPing(context.Context, string, string) (int, error) {
	return 0, errors.New("ICMP probes are only available on Linux")
}
