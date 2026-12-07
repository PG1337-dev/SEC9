package ratelimit

import (
	"testing"
	"time"
)

func TestConnLimitPerIP(t *testing.T) {
	lim := New(Config{MaxConnsPerIP: 5})
	ip := "192.168.1.10"

	for i := 0; i < 5; i++ {
		if !lim.AcquireConn(ip) {
			t.Fatalf("expected conn %d to be allowed", i+1)
		}
	}
	if lim.AcquireConn(ip) {
		t.Fatal("expected 6th conn from same IP to be rejected")
	}
	if !lim.AcquireConn("192.168.1.11") {
		t.Fatal("expected different IP to be allowed")
	}

	lim.ReleaseConn(ip)
	if !lim.AcquireConn(ip) {
		t.Fatal("expected conn after release to be allowed")
	}
}

func TestPubTokenBucket(t *testing.T) {
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	lim := New(Config{
		PubRatePerSec: 10,
		PubBurst:      20,
		Now:           func() time.Time { return now },
	})
	ip := "10.0.0.5"

	for i := 0; i < 20; i++ {
		if !lim.AllowPub(ip) {
			t.Fatalf("expected burst pub %d to be allowed", i+1)
		}
	}
	if lim.AllowPub(ip) {
		t.Fatal("expected 21st pub to be rate limited")
	}

	// Advance 500ms -> refills 5 tokens.
	now = now.Add(500 * time.Millisecond)
	for i := 0; i < 5; i++ {
		if !lim.AllowPub(ip) {
			t.Fatalf("expected refilled pub %d to be allowed", i+1)
		}
	}
	if lim.AllowPub(ip) {
		t.Fatal("expected 6th pub after 500ms to be rate limited")
	}
}
