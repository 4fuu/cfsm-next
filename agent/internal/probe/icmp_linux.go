//go:build linux

package probe

import (
	"context"
	"encoding/binary"
	"errors"
	"net"
	"os"
	"sync/atomic"
	"time"
)

var icmpSequence atomic.Uint32

func icmpPing(ctx context.Context, target, source string) (int, error) {
	host, _, err := splitTarget(target, DefaultPort)
	if err != nil {
		return 0, err
	}
	address, err := resolve(ctx, host, source)
	if err != nil {
		return 0, err
	}
	ipv6 := address.IP.To4() == nil
	network := "ip4:icmp"
	localIP := net.IPv4zero
	if ipv6 {
		network = "ip6:ipv6-icmp"
		localIP = net.IPv6unspecified
	}
	if source != "" {
		ip := net.ParseIP(source)
		if ip == nil {
			return 0, errors.New("invalid ping source")
		}
		localIP = ip
	}
	conn, err := net.ListenIP(network, &net.IPAddr{IP: localIP})
	if err != nil {
		return 0, err
	}
	defer conn.Close()
	deadline := time.Now().Add(DefaultTimeout)
	if contextDeadline, ok := ctx.Deadline(); ok && contextDeadline.Before(deadline) {
		deadline = contextDeadline
	}
	if err := conn.SetDeadline(deadline); err != nil {
		return 0, err
	}
	id := uint16(os.Getpid() + int(icmpSequence.Add(1)))
	sequence := uint16(1)
	message := make([]byte, 16)
	if ipv6 {
		message[0] = 129
	} else {
		message[0] = 8
	}
	binary.BigEndian.PutUint16(message[4:6], id)
	binary.BigEndian.PutUint16(message[6:8], sequence)
	binary.BigEndian.PutUint64(message[8:16], uint64(time.Now().UnixNano()))
	if !ipv6 {
		binary.BigEndian.PutUint16(message[2:4], icmpChecksum(message))
	}
	start := time.Now()
	if _, err := conn.WriteTo(message, address); err != nil {
		return 0, err
	}
	expectedType := byte(0)
	if ipv6 {
		expectedType = 129
	}
	buffer := make([]byte, 1500)
	for {
		n, _, err := conn.ReadFrom(buffer)
		if err != nil {
			return 0, err
		}
		replyType, replyID, replySequence, ok := parseICMPReply(buffer[:n], ipv6)
		if !ok || replyType != expectedType || replyID != id || replySequence != sequence {
			continue
		}
		ms := int(time.Since(start).Milliseconds())
		if ms < 1 {
			ms = 1
		}
		return ms, nil
	}
}

func parseICMPReply(data []byte, ipv6 bool) (byte, uint16, uint16, bool) {
	if !ipv6 && len(data) >= 20 && data[0]>>4 == 4 {
		headerLength := int(data[0]&0x0f) * 4
		if headerLength < 20 || headerLength >= len(data) {
			return 0, 0, 0, false
		}
		data = data[headerLength:]
	}
	if len(data) < 8 {
		return 0, 0, 0, false
	}
	return data[0], binary.BigEndian.Uint16(data[4:6]), binary.BigEndian.Uint16(data[6:8]), true
}

func icmpChecksum(data []byte) uint16 {
	var sum uint32
	for len(data) >= 2 {
		sum += uint32(binary.BigEndian.Uint16(data[:2]))
		data = data[2:]
	}
	if len(data) == 1 {
		sum += uint32(data[0]) << 8
	}
	for sum>>16 != 0 {
		sum = (sum & 0xffff) + (sum >> 16)
	}
	return ^uint16(sum)
}
