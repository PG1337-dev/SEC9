package ringbuf

import (
	"errors"
	"fmt"
	"testing"
	"time"
)

func TestPushListAckAndDedup(t *testing.T) {
	store := New(Config{})
	mb := "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

	if err := store.Push(mb, "m1", "cGF5bG9hZDE=", "10.0.0.1"); err != nil {
		t.Fatalf("push m1: %v", err)
	}
	// Duplicate msg_id should be ignored idempotently.
	if err := store.Push(mb, "m1", "cGF5bG9hZDE=", "10.0.0.1"); err != nil {
		t.Fatalf("dup push m1: %v", err)
	}
	if err := store.Push(mb, "m2", "cGF5bG9hZDI=", "10.0.0.1"); err != nil {
		t.Fatalf("push m2: %v", err)
	}

	msgs := store.List(mb)
	if len(msgs) != 2 {
		t.Fatalf("expected 2 messages, got %d", len(msgs))
	}
	if msgs[0].MsgID != "m1" || msgs[1].MsgID != "m2" {
		t.Fatalf("unexpected order: %+v", msgs)
	}

	if !store.Ack(mb, "m1") {
		t.Fatal("expected ack m1 to succeed")
	}
	if store.Ack(mb, "m1") {
		t.Fatal("expected duplicate ack m1 to return false")
	}

	msgs = store.List(mb)
	if len(msgs) != 1 || msgs[0].MsgID != "m2" {
		t.Fatalf("expected only m2 remaining, got %+v", msgs)
	}
}

func TestRingBufferOverflowPerMailbox(t *testing.T) {
	store := New(Config{MaxPerMailbox: 5})
	mb := "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

	for i := 0; i < 8; i++ {
		if err := store.Push(mb, fmt.Sprintf("m%d", i), "payload", "10.0.0.1"); err != nil {
			t.Fatalf("push %d: %v", i, err)
		}
	}

	msgs := store.List(mb)
	if len(msgs) != 5 {
		t.Fatalf("expected 5 messages after overflow, got %d", len(msgs))
	}
	if msgs[0].MsgID != "m3" || msgs[4].MsgID != "m7" {
		t.Fatalf("expected m3..m7, got %s..%s", msgs[0].MsgID, msgs[4].MsgID)
	}
}

func TestTTLExpiration(t *testing.T) {
	now := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	store := New(Config{
		TTL: time.Hour,
		Now: func() time.Time { return now },
	})
	mb := "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"

	if err := store.Push(mb, "m1", "payload", "10.0.0.1"); err != nil {
		t.Fatalf("push: %v", err)
	}

	now = now.Add(30 * time.Minute)
	if got := len(store.List(mb)); got != 1 {
		t.Fatalf("expected 1 message before TTL, got %d", got)
	}

	now = now.Add(31 * time.Minute)
	if got := len(store.List(mb)); got != 0 {
		t.Fatalf("expected 0 messages after TTL, got %d", got)
	}
	if store.TotalBytes() != 0 {
		t.Fatalf("expected 0 total bytes after expiration, got %d", store.TotalBytes())
	}
}

func TestPerIPQuotaAndGlobalCap(t *testing.T) {
	mb1 := "1111111111111111111111111111111111111111111111111111111111111111"
	mb2 := "2222222222222222222222222222222222222222222222222222222222222222"

	store := New(Config{
		MaxBytesPerIP:  200,
		MaxGlobalBytes: 250,
	})

	// Each entry size: 64 (mb) + 2 (id) + 40 (payload) = 106 bytes.
	payload := "0123456789012345678901234567890123456789"
	if err := store.Push(mb1, "m1", payload, "10.0.0.1"); err != nil {
		t.Fatalf("push 1: %v", err)
	}
	// Second push from same IP exceeds 200-byte per-IP quota (212 > 200).
	if err := store.Push(mb1, "m2", payload, "10.0.0.1"); !errors.Is(err, ErrIPQuotaExceeded) {
		t.Fatalf("expected ErrIPQuotaExceeded, got %v", err)
	}

	// Push from a second IP fits within global cap (212 <= 250).
	if err := store.Push(mb2, "m3", payload, "10.0.0.2"); err != nil {
		t.Fatalf("push from ip2: %v", err)
	}
	// Push from a third IP triggers global oldest eviction (mb1/m1 evicted).
	if err := store.Push(mb2, "m4", payload, "10.0.0.3"); err != nil {
		t.Fatalf("push from ip3: %v", err)
	}
	if got := len(store.List(mb1)); got != 0 {
		t.Fatalf("expected mb1 to be evicted globally, got %d", got)
	}
	if got := len(store.List(mb2)); got != 2 {
		t.Fatalf("expected 2 messages in mb2, got %d", got)
	}
}
