package agent

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

type trafficState struct {
	RXPrev      uint64
	TXPrev      uint64
	RXPeriod    uint64
	TXPeriod    uint64
	LastCheck   int64
	PeriodStart int64
	Interface   string
}

type trafficStore struct {
	path string
}

func (s trafficStore) read() trafficState {
	data, err := os.ReadFile(s.path)
	if err != nil {
		return trafficState{}
	}
	values := make(map[string]string)
	for _, line := range strings.Split(string(data), "\n") {
		key, value, ok := strings.Cut(strings.TrimSpace(line), "=")
		if ok {
			values[key] = strings.TrimSpace(value)
		}
	}
	return trafficState{
		RXPrev:      uintValue(values["RX_PREV"]),
		TXPrev:      uintValue(values["TX_PREV"]),
		RXPeriod:    uintValue(values["RX_PERIOD"]),
		TXPeriod:    uintValue(values["TX_PERIOD"]),
		LastCheck:   intValue(values["LAST_CHECK"]),
		PeriodStart: intValue(values["PERIOD_START"]),
		Interface:   values["INTERFACE"],
	}
}

func (s trafficStore) write(state trafficState) error {
	if s.path == "" {
		return errors.New("traffic store path is not set")
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o755); err != nil {
		return err
	}
	data := fmt.Sprintf("RX_PREV=%d\nTX_PREV=%d\nRX_PERIOD=%d\nTX_PERIOD=%d\nLAST_CHECK=%d\nPERIOD_START=%d\nINTERFACE=%s\n",
		state.RXPrev, state.TXPrev, state.RXPeriod, state.TXPeriod, state.LastCheck, state.PeriodStart, state.Interface)
	tmp := s.path + ".tmp"
	if err := os.WriteFile(tmp, []byte(data), 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, s.path)
}

func (s trafficStore) update(now time.Time, rx, tx uint64, iface string, resetDay int) (uint64, uint64, error) {
	state := s.read()
	if state.Interface != iface {
		state = trafficState{}
	}
	periodStart := periodStart(now, resetDay)
	if state.LastCheck == 0 {
		state.RXPrev, state.TXPrev = rx, tx
		state.LastCheck = now.Unix()
		state.PeriodStart = periodStart
		state.Interface = iface
		return state.RXPeriod, state.TXPeriod, s.write(state)
	}
	rxDelta := counterDelta(state.RXPrev, rx)
	txDelta := counterDelta(state.TXPrev, tx)
	if periodStart != 0 && state.PeriodStart != 0 && periodStart != state.PeriodStart {
		state.RXPeriod, state.TXPeriod = rxDelta, txDelta
	} else {
		state.RXPeriod += rxDelta
		state.TXPeriod += txDelta
	}
	state.RXPrev, state.TXPrev = rx, tx
	state.LastCheck = now.Unix()
	state.PeriodStart = periodStart
	state.Interface = iface
	return state.RXPeriod, state.TXPeriod, s.write(state)
}

func (s trafficStore) totals(now time.Time, iface string, resetDay int) (uint64, uint64) {
	state := s.read()
	if state.LastCheck == 0 || state.Interface != iface {
		return 0, 0
	}
	if current := periodStart(now, resetDay); current != 0 {
		saved := state.PeriodStart
		if saved == 0 {
			saved = periodStart(time.Unix(state.LastCheck, 0).In(now.Location()), resetDay)
		}
		if saved != current {
			return 0, 0
		}
	}
	return state.RXPeriod, state.TXPeriod
}

func CorrectTraffic(path string, now time.Time, rx, tx uint64, iface string, rxGB, txGB *float64) error {
	return (trafficStore{path: path}).correct(now, rx, tx, iface, rxGB, txGB)
}

func (s trafficStore) correct(now time.Time, rx, tx uint64, iface string, rxGB, txGB *float64) error {
	if rxGB == nil && txGB == nil {
		return nil
	}
	state := s.read()
	state.RXPrev, state.TXPrev = rx, tx
	if rxGB != nil {
		state.RXPeriod = uint64(*rxGB * 1024 * 1024 * 1024)
	}
	if txGB != nil {
		state.TXPeriod = uint64(*txGB * 1024 * 1024 * 1024)
	}
	state.LastCheck = now.Unix()
	state.Interface = iface
	return s.write(state)
}

func periodStart(now time.Time, resetDay int) int64 {
	if resetDay == 0 {
		return 0
	}
	if resetDay < 1 || resetDay > 31 {
		return now.Unix()
	}
	year, month, _ := now.Date()
	thisMonth := resetDate(year, month, resetDay, now.Location())
	if !now.Before(thisMonth) {
		return thisMonth.Unix()
	}
	previousMonth := month - 1
	previousYear := year
	if previousMonth < time.January {
		previousMonth = time.December
		previousYear--
	}
	return resetDate(previousYear, previousMonth, resetDay, now.Location()).Unix()
}

func resetDate(year int, month time.Month, day int, location *time.Location) time.Time {
	lastDay := time.Date(year, month+1, 0, 0, 0, 0, 0, location).Day()
	if day <= lastDay {
		return time.Date(year, month, day, 0, 0, 0, 0, location)
	}
	nextMonth := month + 1
	nextYear := year
	if nextMonth > time.December {
		nextMonth = time.January
		nextYear++
	}
	return time.Date(nextYear, nextMonth, 1, 0, 0, 0, 0, location)
}

func counterDelta(previous, current uint64) uint64 {
	if current < previous {
		return 0
	}
	return current - previous
}

func uintValue(raw string) uint64 {
	value, _ := strconv.ParseUint(strings.TrimSpace(raw), 10, 64)
	return value
}

func intValue(raw string) int64 {
	value, _ := strconv.ParseInt(strings.TrimSpace(raw), 10, 64)
	return value
}
