package ratelimit

import (
	"sync"
	"time"
)

const (
	DefaultMaxConnsPerIP = 5
	DefaultPubRatePerSec = 10.0
	DefaultPubBurst      = 20.0
)

// Config configures per-IP connection and PUB rate limits.
type Config struct {
	MaxConnsPerIP int
	PubRatePerSec float64
	PubBurst      float64
	Now           func() time.Time
}

type bucket struct {
	tokens float64
	last   time.Time
}

// Limiter enforces per-IP concurrent connection caps and PUB token buckets.
type Limiter struct {
	mu            sync.Mutex
	maxConnsPerIP int
	pubRatePerSec float64
	pubBurst      float64
	now           func() time.Time

	conns   map[string]int
	buckets map[string]*bucket
}

// New creates a new Limiter with safe defaults.
func New(cfg Config) *Limiter {
	if cfg.MaxConnsPerIP <= 0 {
		cfg.MaxConnsPerIP = DefaultMaxConnsPerIP
	}
	if cfg.PubRatePerSec <= 0 {
		cfg.PubRatePerSec = DefaultPubRatePerSec
	}
	if cfg.PubBurst <= 0 {
		cfg.PubBurst = DefaultPubBurst
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}

	return &Limiter{
		maxConnsPerIP: cfg.MaxConnsPerIP,
		pubRatePerSec: cfg.PubRatePerSec,
		pubBurst:      cfg.PubBurst,
		now:           cfg.Now,
		conns:         make(map[string]int),
		buckets:       make(map[string]*bucket),
	}
}

// AcquireConn tries to reserve one connection slot for `ip`.
func (l *Limiter) AcquireConn(ip string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()

	if l.conns[ip] >= l.maxConnsPerIP {
		return false
	}
	l.conns[ip]++
	return true
}

// ReleaseConn frees one connection slot for `ip`.
func (l *Limiter) ReleaseConn(ip string) {
	l.mu.Lock()
	defer l.mu.Unlock()

	if l.conns[ip] <= 1 {
		delete(l.conns, ip)
	} else {
		l.conns[ip]--
	}
}

// AllowPub consumes 1 token from `ip`'s PUB token bucket.
func (l *Limiter) AllowPub(ip string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.now()
	b, ok := l.buckets[ip]
	if !ok {
		b = &bucket{
			tokens: l.pubBurst,
			last:   now,
		}
		l.buckets[ip] = b
	}

	elapsed := now.Sub(b.last).Seconds()
	if elapsed > 0 {
		b.tokens += elapsed * l.pubRatePerSec
		if b.tokens > l.pubBurst {
			b.tokens = l.pubBurst
		}
		b.last = now
	}

	if b.tokens < 1.0 {
		return false
	}
	b.tokens -= 1.0
	return true
}

// CleanupStale removes idle token buckets older than `maxIdle`.
func (l *Limiter) CleanupStale(maxIdle time.Duration) {
	l.mu.Lock()
	defer l.mu.Unlock()

	now := l.now()
	for ip, b := range l.buckets {
		if l.conns[ip] == 0 && now.Sub(b.last) >= maxIdle {
			delete(l.buckets, ip)
		}
	}
}
