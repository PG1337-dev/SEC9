package hub

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"sec9-relay/internal/ratelimit"
	"sec9-relay/internal/ringbuf"
)

func startTestServer(t *testing.T, store *ringbuf.Store, limiter *ratelimit.Limiter) (*httptest.Server, string) {
	t.Helper()
	h := New(store, limiter)
	srv := httptest.NewServer(h.Handler())
	t.Cleanup(srv.Close)
	wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/ws"
	return srv, wsURL
}

func dialWS(t *testing.T, wsURL string) *websocket.Conn {
	t.Helper()
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err != nil {
		t.Fatalf("dial ws: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close() })
	return conn
}

func writeJSON(t *testing.T, conn *websocket.Conn, v any) {
	t.Helper()
	_ = conn.SetWriteDeadline(time.Now().Add(2 * time.Second))
	if err := conn.WriteJSON(v); err != nil {
		t.Fatalf("write json: %v", err)
	}
}

func readFrame(t *testing.T, conn *websocket.Conn) OutgoingFrame {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	var f OutgoingFrame
	if err := conn.ReadJSON(&f); err != nil {
		t.Fatalf("read json: %v", err)
	}
	return f
}

func TestHealthzAndPing(t *testing.T) {
	srv, wsURL := startTestServer(t, ringbuf.New(ringbuf.Config{}), ratelimit.New(ratelimit.Config{}))

	resp, err := http.Get(srv.URL + "/healthz")
	if err != nil {
		t.Fatalf("healthz: %v", err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("expected 200, got %d", resp.StatusCode)
	}

	c := dialWS(t, wsURL)
	writeJSON(t, c, IncomingFrame{Type: "ping"})
	got := readFrame(t, c)
	if got.Type != "pong" {
		t.Fatalf("expected pong, got %+v", got)
	}
}

func TestOnlineDeliveryAndOfflineDrain(t *testing.T) {
	store := ringbuf.New(ringbuf.Config{})
	limiter := ratelimit.New(ratelimit.Config{})
	_, wsURL := startTestServer(t, store, limiter)

	bobReadCap := "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
	bobMailbox, err := DeriveMailboxID(bobReadCap)
	if err != nil {
		t.Fatalf("derive mailbox: %v", err)
	}

	alice := dialWS(t, wsURL)

	// 1. Alice publishes while Bob is offline -> buffered in ringbuf.
	writeJSON(t, alice, IncomingFrame{
		Type:    "pub",
		To:      bobMailbox,
		MsgID:   "msg-offline-1",
		Payload: "b2ZmbGluZTE=",
	})
	ack := readFrame(t, alice)
	if ack.Type != "pub_ack" || ack.MsgID != "msg-offline-1" {
		t.Fatalf("expected pub_ack, got %+v", ack)
	}

	// 2. Bob connects and subscribes -> immediately receives buffered offline message.
	bob := dialWS(t, wsURL)
	writeJSON(t, bob, IncomingFrame{
		Type:     "sub",
		ReadCaps: []string{bobReadCap},
	})
	msg := readFrame(t, bob)
	if msg.Type != "msg" || msg.MsgID != "msg-offline-1" || msg.Payload != "b2ZmbGluZTE=" || msg.To != bobMailbox {
		t.Fatalf("unexpected offline msg: %+v", msg)
	}

	// Bob ACKs the message -> removed from ringbuf.
	writeJSON(t, bob, IncomingFrame{
		Type:      "ack",
		MailboxID: bobMailbox,
		MsgID:     "msg-offline-1",
	})

	// 3. Alice publishes while Bob is online -> immediate delivery.
	writeJSON(t, alice, IncomingFrame{
		Type:    "pub",
		To:      bobMailbox,
		MsgID:   "msg-online-2",
		Payload: "b25saW5lMg==",
	})
	ack2 := readFrame(t, alice)
	if ack2.Type != "pub_ack" || ack2.MsgID != "msg-online-2" {
		t.Fatalf("expected pub_ack 2, got %+v", ack2)
	}
	msg2 := readFrame(t, bob)
	if msg2.Type != "msg" || msg2.MsgID != "msg-online-2" || msg2.Payload != "b25saW5lMg==" {
		t.Fatalf("unexpected online msg: %+v", msg2)
	}

	// Confirm msg-offline-1 was deleted on ACK while msg-online-2 remains until ACKed.
	remaining := store.List(bobMailbox)
	if len(remaining) != 1 || remaining[0].MsgID != "msg-online-2" {
		t.Fatalf("expected only msg-online-2 in store, got %+v", remaining)
	}
}

func TestAckSpoofingRejected(t *testing.T) {
	store := ringbuf.New(ringbuf.Config{})
	limiter := ratelimit.New(ratelimit.Config{})
	_, wsURL := startTestServer(t, store, limiter)

	victimCap := "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	victimMailbox, _ := DeriveMailboxID(victimCap)

	sender := dialWS(t, wsURL)
	attacker := dialWS(t, wsURL)

	writeJSON(t, sender, IncomingFrame{
		Type:    "pub",
		To:      victimMailbox,
		MsgID:   "secret-1",
		Payload: "Y2lwaGVydGV4dA==",
	})
	_ = readFrame(t, sender) // pub_ack

	// Attacker knows victimMailbox but NOT victimCap, attempts to spoof ACK.
	writeJSON(t, attacker, IncomingFrame{
		Type:      "ack",
		MailboxID: victimMailbox,
		MsgID:     "secret-1",
	})
	errFrame := readFrame(t, attacker)
	if errFrame.Type != "error" || errFrame.Code != "unauthorized" {
		t.Fatalf("expected unauthorized error, got %+v", errFrame)
	}

	// Message MUST still be present in buffer for the legitimate subscriber.
	if got := len(store.List(victimMailbox)); got != 1 {
		t.Fatalf("spoofed ACK deleted buffered message! remaining=%d", got)
	}
}

func TestRingBufferOverflowViaHub(t *testing.T) {
	store := ringbuf.New(ringbuf.Config{MaxPerMailbox: 50})
	limiter := ratelimit.New(ratelimit.Config{PubRatePerSec: 1000, PubBurst: 1000})
	_, wsURL := startTestServer(t, store, limiter)

	capHex := "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"
	mb, _ := DeriveMailboxID(capHex)

	sender := dialWS(t, wsURL)
	for i := 0; i < 60; i++ {
		writeJSON(t, sender, IncomingFrame{
			Type:    "pub",
			To:      mb,
			MsgID:   fmt.Sprintf("m-%02d", i),
			Payload: "cGF5bG9hZA==",
		})
		ack := readFrame(t, sender)
		if ack.Type != "pub_ack" {
			t.Fatalf("expected pub_ack at %d, got %+v", i, ack)
		}
	}

	// Receiver subscribes and should receive exactly 50 messages: m-10 .. m-59.
	recv := dialWS(t, wsURL)
	writeJSON(t, recv, IncomingFrame{Type: "sub", ReadCaps: []string{capHex}})

	first := readFrame(t, recv)
	if first.MsgID != "m-10" {
		t.Fatalf("expected oldest kept message m-10, got %s", first.MsgID)
	}
	var last OutgoingFrame
	for i := 1; i < 50; i++ {
		last = readFrame(t, recv)
	}
	if last.MsgID != "m-59" {
		t.Fatalf("expected newest message m-59, got %s", last.MsgID)
	}
}

func TestPerIPConnectionLimit(t *testing.T) {
	store := ringbuf.New(ringbuf.Config{})
	limiter := ratelimit.New(ratelimit.Config{MaxConnsPerIP: 5})
	_, wsURL := startTestServer(t, store, limiter)

	conns := make([]*websocket.Conn, 0, 5)
	for i := 0; i < 5; i++ {
		conns = append(conns, dialWS(t, wsURL))
	}

	// 6th connection from the same loopback IP must fail with HTTP 429.
	_, resp, err := websocket.DefaultDialer.Dial(wsURL, nil)
	if err == nil {
		t.Fatal("expected 6th connection to be rejected")
	}
	if resp == nil || resp.StatusCode != http.StatusTooManyRequests {
		t.Fatalf("expected HTTP 429, got resp=%v err=%v", resp, err)
	}

	// Close one connection, wait briefly for cleanup, then 6th should succeed.
	_ = conns[0].Close()
	deadline := time.Now().Add(2 * time.Second)
	for {
		c, _, dialErr := websocket.DefaultDialer.Dial(wsURL, nil)
		if dialErr == nil {
			_ = c.Close()
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("connection slot was not released after close: %v", dialErr)
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func TestOriginPolicy(t *testing.T) {
	store := ringbuf.New(ringbuf.Config{})
	limiter := ratelimit.New(ratelimit.Config{})
	_, wsURL := startTestServer(t, store, limiter)

	// Foreign web origin must be rejected with HTTP 403.
	evilHeaders := http.Header{}
	evilHeaders.Set("Origin", "https://evil.example")
	_, resp, err := websocket.DefaultDialer.Dial(wsURL, evilHeaders)
	if err == nil {
		t.Fatal("expected https://evil.example origin to be rejected")
	}
	if resp == nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected HTTP 403 for foreign origin, got resp=%v err=%v", resp, err)
	}

	// chrome-extension:// origin must be allowed.
	extHeaders := http.Header{}
	extHeaders.Set("Origin", "chrome-extension://abcdefghijklmnopabcdefghijklmnop")
	conn, _, err := websocket.DefaultDialer.Dial(wsURL, extHeaders)
	if err != nil {
		t.Fatalf("expected chrome-extension:// origin to be allowed, got: %v", err)
	}
	_ = conn.Close()
}

func TestDuplicateSubDoesNotConsumeLimit(t *testing.T) {
	store := ringbuf.New(ringbuf.Config{})
	limiter := ratelimit.New(ratelimit.Config{})
	_, wsURL := startTestServer(t, store, limiter)

	c := dialWS(t, wsURL)
	capHex := "1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef"

	// Re-subscribing to the same read_cap > MaxSubsPerConn times must never trigger sub_limit.
	for i := 0; i < MaxSubsPerConn+5; i++ {
		writeJSON(t, c, IncomingFrame{
			Type:     "sub",
			ReadCaps: []string{capHex},
		})
	}

	// Verify connection is still healthy and no sub_limit error was queued.
	writeJSON(t, c, IncomingFrame{Type: "ping"})
	got := readFrame(t, c)
	if got.Type != "pong" {
		t.Fatalf("expected pong after repeated SUB, got %+v", got)
	}
}
