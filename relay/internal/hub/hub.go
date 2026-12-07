package hub

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"sec9-relay/internal/ratelimit"
	"sec9-relay/internal/ringbuf"
)

const (
	MaxFrameSize   = 16 * 1024 // 16 KiB
	SendBufSize    = 256       // bounded client outbound queue
	MaxSubsPerConn = 256
	ReadDeadline   = 90 * time.Second
	WriteDeadline  = 10 * time.Second
	PingInterval   = 30 * time.Second
)

// Config configures security and transport options for the relay Hub.
type Config struct {
	AllowedOrigins   []string
	TrustProxyHeader bool
}

// IncomingFrame is the JSON wire envelope sent by clients to the relay.
type IncomingFrame struct {
	Type      string   `json:"type"`
	ReadCaps  []string `json:"read_caps,omitempty"`
	To        string   `json:"to,omitempty"`
	MsgID     string   `json:"msg_id,omitempty"`
	Payload   string   `json:"payload,omitempty"`
	MailboxID string   `json:"mailbox_id,omitempty"`
}

// OutgoingFrame is the JSON wire envelope sent by the relay to clients.
type OutgoingFrame struct {
	Type    string `json:"type"`
	To      string `json:"to,omitempty"`
	MsgID   string `json:"msg_id,omitempty"`
	Payload string `json:"payload,omitempty"`
	Code    string `json:"code,omitempty"`
	Message string `json:"message,omitempty"`
}

// DeriveMailboxID computes hex(SHA256(decode_hex(readCapHex))).
func DeriveMailboxID(readCapHex string) (string, error) {
	if len(readCapHex) != 64 {
		return "", errors.New("read_cap must be 64 hex chars")
	}
	raw, err := hex.DecodeString(readCapHex)
	if err != nil || len(raw) != 32 {
		return "", errors.New("invalid read_cap hex")
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:]), nil
}

func validateHex64(s string) (string, bool) {
	if len(s) != 64 {
		return "", false
	}
	if _, err := hex.DecodeString(s); err != nil {
		return "", false
	}
	return strings.ToLower(s), true
}

type client struct {
	hub       *Hub
	conn      *websocket.Conn
	ip        string
	send      chan []byte
	done      chan struct{}
	closeOnce sync.Once

	mu   sync.Mutex
	subs map[string]struct{} // authorized mailbox_ids for this connection
}

func (c *client) disconnect() {
	c.closeOnce.Do(func() {
		close(c.done)
		_ = c.conn.Close()
	})
}

func (c *client) enqueue(data []byte) {
	select {
	case <-c.done:
		return
	default:
	}

	select {
	case c.send <- data:
	default:
		// Slow consumer: drop connection without blocking other clients.
		c.disconnect()
	}
}

func (c *client) sendFrame(frame OutgoingFrame) {
	data, err := json.Marshal(frame)
	if err != nil {
		return
	}
	c.enqueue(data)
}

func (c *client) sendError(code, msg string) {
	c.sendFrame(OutgoingFrame{
		Type:    "error",
		Code:    code,
		Message: msg,
	})
}

func (c *client) isSubscribed(mailboxID string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	_, ok := c.subs[mailboxID]
	return ok
}

// Hub routes opaque frames between WebSocket clients and the bounded RAM ring buffer.
type Hub struct {
	store            *ringbuf.Store
	limiter          *ratelimit.Limiter
	upgrader         websocket.Upgrader
	allowedOrigins   map[string]struct{}
	trustProxyHeader bool

	mu   sync.RWMutex
	subs map[string]map[*client]struct{} // mailbox_id -> active clients
}

// New creates a new Hub backed by `store` and `limiter` using default security config.
func New(store *ringbuf.Store, limiter *ratelimit.Limiter) *Hub {
	return NewWithConfig(store, limiter, Config{})
}

// NewWithConfig creates a new Hub with explicit origin and proxy header settings.
func NewWithConfig(store *ringbuf.Store, limiter *ratelimit.Limiter, cfg Config) *Hub {
	allowed := make(map[string]struct{}, len(cfg.AllowedOrigins))
	for _, o := range cfg.AllowedOrigins {
		trimmed := strings.TrimSpace(o)
		if trimmed != "" {
			allowed[trimmed] = struct{}{}
		}
	}

	h := &Hub{
		store:            store,
		limiter:          limiter,
		allowedOrigins:   allowed,
		trustProxyHeader: cfg.TrustProxyHeader,
		subs:             make(map[string]map[*client]struct{}),
	}
	h.upgrader = websocket.Upgrader{
		ReadBufferSize:  4096,
		WriteBufferSize: 4096,
		CheckOrigin:     h.checkOrigin,
	}
	return h
}

func (h *Hub) checkOrigin(r *http.Request) bool {
	origin := r.Header.Get("Origin")
	if origin == "" {
		return true
	}
	if strings.HasPrefix(origin, "chrome-extension://") {
		return true
	}
	_, ok := h.allowedOrigins[origin]
	return ok
}

// Handler returns an http.Handler serving `/ws` and `/healthz`.
func (h *Hub) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/healthz", h.handleHealthz)
	mux.HandleFunc("/ws", h.handleWS)
	return mux
}

func (h *Hub) handleHealthz(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write([]byte(`{"status":"ok"}`))
}

func (h *Hub) extractClientIP(r *http.Request) string {
	if h.trustProxyHeader {
		if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
			first := strings.TrimSpace(strings.Split(xff, ",")[0])
			if first != "" {
				return first
			}
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func (h *Hub) handleWS(w http.ResponseWriter, r *http.Request) {
	ip := h.extractClientIP(r)
	if !h.limiter.AcquireConn(ip) {
		http.Error(w, "too many connections", http.StatusTooManyRequests)
		return
	}

	conn, err := h.upgrader.Upgrade(w, r, nil)
	if err != nil {
		h.limiter.ReleaseConn(ip)
		return
	}

	c := &client{
		hub:  h,
		conn: conn,
		ip:   ip,
		send: make(chan []byte, SendBufSize),
		done: make(chan struct{}),
		subs: make(map[string]struct{}),
	}

	go c.writePump()
	c.readPump()
}

func (c *client) readPump() {
	defer func() {
		c.hub.unregisterClient(c)
		c.disconnect()
		c.hub.limiter.ReleaseConn(c.ip)
	}()

	c.conn.SetReadLimit(MaxFrameSize)
	_ = c.conn.SetReadDeadline(time.Now().Add(ReadDeadline))
	c.conn.SetPongHandler(func(string) error {
		return c.conn.SetReadDeadline(time.Now().Add(ReadDeadline))
	})

	for {
		msgType, raw, err := c.conn.ReadMessage()
		if err != nil {
			return
		}
		_ = c.conn.SetReadDeadline(time.Now().Add(ReadDeadline))

		if msgType != websocket.TextMessage {
			c.sendError("invalid_frame", "expected text JSON frame")
			continue
		}

		var frame IncomingFrame
		if err := json.Unmarshal(raw, &frame); err != nil {
			c.sendError("invalid_json", "malformed JSON frame")
			continue
		}

		c.hub.handleFrame(c, &frame)
	}
}

func (c *client) writePump() {
	ticker := time.NewTicker(PingInterval)
	defer func() {
		ticker.Stop()
		c.disconnect()
	}()

	for {
		select {
		case <-c.done:
			return
		case data := <-c.send:
			_ = c.conn.SetWriteDeadline(time.Now().Add(WriteDeadline))
			if err := c.conn.WriteMessage(websocket.TextMessage, data); err != nil {
				return
			}
		case <-ticker.C:
			_ = c.conn.SetWriteDeadline(time.Now().Add(WriteDeadline))
			if err := c.conn.WriteMessage(websocket.PingMessage, nil); err != nil {
				return
			}
		}
	}
}

func (h *Hub) handleFrame(c *client, f *IncomingFrame) {
	switch f.Type {
	case "ping":
		c.sendFrame(OutgoingFrame{Type: "pong"})
	case "sub":
		h.handleSub(c, f.ReadCaps)
	case "unsub":
		h.handleUnsub(c, f.ReadCaps)
	case "pub":
		h.handlePub(c, f)
	case "ack":
		h.handleAck(c, f)
	default:
		c.sendError("unknown_type", "unsupported frame type")
	}
}

func (h *Hub) handleSub(c *client, readCaps []string) {
	if len(readCaps) == 0 {
		c.sendError("invalid_sub", "read_caps must not be empty")
		return
	}

	derived := make([]string, 0, len(readCaps))
	for _, rc := range readCaps {
		mb, err := DeriveMailboxID(rc)
		if err != nil {
			c.sendError("invalid_read_cap", "read_cap must be 64-char hex")
			return
		}
		derived = append(derived, mb)
	}

	c.mu.Lock()
	newCount := 0
	seen := make(map[string]struct{}, len(derived))
	for _, mb := range derived {
		if _, dup := seen[mb]; dup {
			continue
		}
		seen[mb] = struct{}{}
		if _, exists := c.subs[mb]; !exists {
			newCount++
		}
	}
	if len(c.subs)+newCount > MaxSubsPerConn {
		c.mu.Unlock()
		c.sendError("sub_limit", "maximum subscriptions per connection exceeded")
		return
	}
	for mb := range seen {
		c.subs[mb] = struct{}{}
	}
	c.mu.Unlock()

	h.mu.Lock()
	for _, mb := range derived {
		if h.subs[mb] == nil {
			h.subs[mb] = make(map[*client]struct{})
		}
		h.subs[mb][c] = struct{}{}
	}
	h.mu.Unlock()

	// Drain any buffered offline messages for each subscribed mailbox.
	for _, mb := range derived {
		buffered := h.store.List(mb)
		for _, m := range buffered {
			c.sendFrame(OutgoingFrame{
				Type:    "msg",
				To:      m.MailboxID,
				MsgID:   m.MsgID,
				Payload: m.Payload,
			})
		}
	}
}

func (h *Hub) handleUnsub(c *client, readCaps []string) {
	if len(readCaps) == 0 {
		return
	}

	derived := make([]string, 0, len(readCaps))
	for _, rc := range readCaps {
		mb, err := DeriveMailboxID(rc)
		if err != nil {
			c.sendError("invalid_read_cap", "read_cap must be 64-char hex")
			return
		}
		derived = append(derived, mb)
	}

	c.mu.Lock()
	for _, mb := range derived {
		delete(c.subs, mb)
	}
	c.mu.Unlock()

	h.mu.Lock()
	for _, mb := range derived {
		if set := h.subs[mb]; set != nil {
			delete(set, c)
			if len(set) == 0 {
				delete(h.subs, mb)
			}
		}
	}
	h.mu.Unlock()
}

func (h *Hub) handlePub(c *client, f *IncomingFrame) {
	if !h.limiter.AllowPub(c.ip) {
		c.sendError("rate_limited", "PUB rate limit exceeded")
		return
	}

	to, ok := validateHex64(f.To)
	if !ok {
		c.sendError("invalid_mailbox", "to must be 64-char hex mailbox_id")
		return
	}
	if f.MsgID == "" || len(f.MsgID) > 128 {
		c.sendError("invalid_msg_id", "msg_id must be 1..128 chars")
		return
	}
	if f.Payload == "" {
		c.sendError("invalid_payload", "payload must not be empty")
		return
	}

	if err := h.store.Push(to, f.MsgID, f.Payload, c.ip); err != nil {
		code := "buffer_full"
		if errors.Is(err, ringbuf.ErrIPQuotaExceeded) {
			code = "ip_quota_exceeded"
		}
		c.sendError(code, err.Error())
		return
	}

	// Acknowledge receipt to publisher.
	c.sendFrame(OutgoingFrame{
		Type:  "pub_ack",
		MsgID: f.MsgID,
	})

	// Fan out to all online subscribers of `to`.
	outBytes, err := json.Marshal(OutgoingFrame{
		Type:    "msg",
		To:      to,
		MsgID:   f.MsgID,
		Payload: f.Payload,
	})
	if err != nil {
		return
	}

	h.mu.RLock()
	targets := make([]*client, 0, len(h.subs[to]))
	for sub := range h.subs[to] {
		targets = append(targets, sub)
	}
	h.mu.RUnlock()

	for _, sub := range targets {
		sub.enqueue(outBytes)
	}
}

func (h *Hub) handleAck(c *client, f *IncomingFrame) {
	mb, ok := validateHex64(f.MailboxID)
	if !ok {
		c.sendError("invalid_mailbox", "mailbox_id must be 64-char hex")
		return
	}
	if f.MsgID == "" || len(f.MsgID) > 128 {
		c.sendError("invalid_msg_id", "msg_id must be 1..128 chars")
		return
	}

	// Security check: only a connection authorized via SUB(read_cap) for this mailbox may ACK.
	if !c.isSubscribed(mb) {
		c.sendError("unauthorized", "connection is not subscribed to mailbox")
		return
	}

	h.store.Ack(mb, f.MsgID)
}

func (h *Hub) unregisterClient(c *client) {
	c.mu.Lock()
	mailboxes := make([]string, 0, len(c.subs))
	for mb := range c.subs {
		mailboxes = append(mailboxes, mb)
	}
	c.subs = make(map[string]struct{})
	c.mu.Unlock()

	h.mu.Lock()
	for _, mb := range mailboxes {
		if set := h.subs[mb]; set != nil {
			delete(set, c)
			if len(set) == 0 {
				delete(h.subs, mb)
			}
		}
	}
	h.mu.Unlock()
}
