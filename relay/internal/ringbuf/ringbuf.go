package ringbuf

import (
	"errors"
	"sync"
	"time"
)

const (
	DefaultMaxPerMailbox  = 50
	DefaultTTL            = 24 * time.Hour
	DefaultMaxGlobalBytes = 64 * 1024 * 1024 // 64 MiB
	DefaultMaxBytesPerIP  = 2 * 1024 * 1024  // 2 MiB
)

var (
	ErrIPQuotaExceeded     = errors.New("per-IP buffer quota exceeded")
	ErrGlobalQuotaExceeded = errors.New("global buffer quota exceeded")
)

// Config configures the bounded in-memory ring buffer.
type Config struct {
	MaxPerMailbox  int
	TTL            time.Duration
	MaxGlobalBytes int64
	MaxBytesPerIP  int64
	Now            func() time.Time
}

// Message is an opaque encrypted frame stored in RAM until ACK or TTL expiration.
type Message struct {
	MailboxID string
	MsgID     string
	Payload   string
	SenderIP  string
	StoredAt  time.Time
	SizeBytes int64
}

// Store is a concurrency-safe bounded RAM ring buffer keyed by mailbox_id.
type Store struct {
	mu             sync.Mutex
	maxPerMailbox  int
	ttl            time.Duration
	maxGlobalBytes int64
	maxBytesPerIP  int64
	now            func() time.Time

	mailboxes  map[string][]*Message
	ipBytes    map[string]int64
	totalBytes int64
}

// New creates a new bounded ring buffer Store with safe defaults.
func New(cfg Config) *Store {
	if cfg.MaxPerMailbox <= 0 {
		cfg.MaxPerMailbox = DefaultMaxPerMailbox
	}
	if cfg.TTL <= 0 {
		cfg.TTL = DefaultTTL
	}
	if cfg.MaxGlobalBytes <= 0 {
		cfg.MaxGlobalBytes = DefaultMaxGlobalBytes
	}
	if cfg.MaxBytesPerIP <= 0 {
		cfg.MaxBytesPerIP = DefaultMaxBytesPerIP
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}

	return &Store{
		maxPerMailbox:  cfg.MaxPerMailbox,
		ttl:            cfg.TTL,
		maxGlobalBytes: cfg.MaxGlobalBytes,
		maxBytesPerIP:  cfg.MaxBytesPerIP,
		now:            cfg.Now,
		mailboxes:      make(map[string][]*Message),
		ipBytes:        make(map[string]int64),
	}
}

// Push stores a message in the target mailbox ring buffer.
// Duplicate msg_id in the same mailbox is a no-op (idempotent retry).
func (s *Store) Push(mailboxID, msgID, payload, senderIP string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := s.now()
	s.evictExpiredLocked(mailboxID, now)

	// Idempotent deduplication for retried PUB frames.
	for _, existing := range s.mailboxes[mailboxID] {
		if existing.MsgID == msgID {
			return nil
		}
	}

	msgSize := int64(len(mailboxID) + len(msgID) + len(payload))
	if msgSize > s.maxGlobalBytes {
		return ErrGlobalQuotaExceeded
	}
	if s.ipBytes[senderIP]+msgSize > s.maxBytesPerIP {
		return ErrIPQuotaExceeded
	}

	// Evict oldest entry in this mailbox if per-mailbox cap is reached.
	queue := s.mailboxes[mailboxID]
	for len(queue) >= s.maxPerMailbox {
		oldest := queue[0]
		queue[0] = nil
		queue = queue[1:]
		s.accountRemoveLocked(oldest)
	}
	s.mailboxes[mailboxID] = queue

	// Enforce global RAM cap by evicting expired messages first, then oldest globally.
	if s.totalBytes+msgSize > s.maxGlobalBytes {
		s.evictAllExpiredLocked(now)
	}
	for s.totalBytes+msgSize > s.maxGlobalBytes {
		if !s.evictOldestGlobalLocked() {
			return ErrGlobalQuotaExceeded
		}
	}

	msg := &Message{
		MailboxID: mailboxID,
		MsgID:     msgID,
		Payload:   payload,
		SenderIP:  senderIP,
		StoredAt:  now,
		SizeBytes: msgSize,
	}
	s.mailboxes[mailboxID] = append(s.mailboxes[mailboxID], msg)
	s.totalBytes += msgSize
	s.ipBytes[senderIP] += msgSize
	return nil
}

// List returns a copy of all non-expired buffered messages for `mailboxID`.
func (s *Store) List(mailboxID string) []Message {
	s.mu.Lock()
	defer s.mu.Unlock()

	s.evictExpiredLocked(mailboxID, s.now())
	queue := s.mailboxes[mailboxID]
	if len(queue) == 0 {
		return nil
	}

	out := make([]Message, len(queue))
	for i, m := range queue {
		out[i] = *m
	}
	return out
}

// Ack removes a specific message from `mailboxID` once acknowledged by an authorized subscriber.
func (s *Store) Ack(mailboxID, msgID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()

	queue := s.mailboxes[mailboxID]
	for i, m := range queue {
		if m.MsgID == msgID {
			s.accountRemoveLocked(m)
			copy(queue[i:], queue[i+1:])
			queue[len(queue)-1] = nil
			queue = queue[:len(queue)-1]
			if len(queue) == 0 {
				delete(s.mailboxes, mailboxID)
			} else {
				s.mailboxes[mailboxID] = queue
			}
			return true
		}
	}
	return false
}

// CleanupExpired sweeps all mailboxes and removes messages older than TTL.
func (s *Store) CleanupExpired() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.evictAllExpiredLocked(s.now())
}

// TotalBytes returns current memory usage tracked across all buffered messages.
func (s *Store) TotalBytes() int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.totalBytes
}

func (s *Store) accountRemoveLocked(m *Message) {
	s.totalBytes -= m.SizeBytes
	if s.totalBytes < 0 {
		s.totalBytes = 0
	}
	s.ipBytes[m.SenderIP] -= m.SizeBytes
	if s.ipBytes[m.SenderIP] <= 0 {
		delete(s.ipBytes, m.SenderIP)
	}
}

func (s *Store) evictExpiredLocked(mailboxID string, now time.Time) int {
	queue := s.mailboxes[mailboxID]
	if len(queue) == 0 {
		return 0
	}

	removed := 0
	kept := queue[:0]
	for _, m := range queue {
		if now.Sub(m.StoredAt) >= s.ttl {
			s.accountRemoveLocked(m)
			removed++
		} else {
			kept = append(kept, m)
		}
	}
	for i := len(kept); i < len(queue); i++ {
		queue[i] = nil
	}
	if len(kept) == 0 {
		delete(s.mailboxes, mailboxID)
	} else {
		s.mailboxes[mailboxID] = kept
	}
	return removed
}

func (s *Store) evictAllExpiredLocked(now time.Time) int {
	removed := 0
	for mailboxID := range s.mailboxes {
		removed += s.evictExpiredLocked(mailboxID, now)
	}
	return removed
}

func (s *Store) evictOldestGlobalLocked() bool {
	var oldestMailbox string
	var oldestTime time.Time
	found := false

	for mailboxID, queue := range s.mailboxes {
		if len(queue) == 0 {
			continue
		}
		if !found || queue[0].StoredAt.Before(oldestTime) {
			oldestMailbox = mailboxID
			oldestTime = queue[0].StoredAt
			found = true
		}
	}
	if !found {
		return false
	}

	queue := s.mailboxes[oldestMailbox]
	oldest := queue[0]
	queue[0] = nil
	s.accountRemoveLocked(oldest)
	queue = queue[1:]
	if len(queue) == 0 {
		delete(s.mailboxes, oldestMailbox)
	} else {
		s.mailboxes[oldestMailbox] = queue
	}
	return true
}
