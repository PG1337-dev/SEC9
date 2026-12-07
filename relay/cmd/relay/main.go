package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"sec9-relay/internal/hub"
	"sec9-relay/internal/ratelimit"
	"sec9-relay/internal/ringbuf"
)

func main() {
	addr := os.Getenv("RELAY_ADDR")
	if addr == "" {
		if port := strings.TrimSpace(os.Getenv("PORT")); port != "" {
			addr = ":" + port
		} else {
			addr = ":8080"
		}
	}

	var allowedOrigins []string
	if raw := os.Getenv("ALLOWED_ORIGINS"); raw != "" {
		allowedOrigins = strings.Split(raw, ",")
	}
	trustProxy := strings.EqualFold(strings.TrimSpace(os.Getenv("TRUST_PROXY_HEADER")), "true")

	store := ringbuf.New(ringbuf.Config{})
	limiter := ratelimit.New(ratelimit.Config{})
	h := hub.NewWithConfig(store, limiter, hub.Config{
		AllowedOrigins:   allowedOrigins,
		TrustProxyHeader: trustProxy,
	})

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	// Periodic background eviction of expired messages and stale IP buckets.
	go func() {
		ticker := time.NewTicker(5 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				store.CleanupExpired()
				limiter.CleanupStale(10 * time.Minute)
			}
		}
	}()

	srv := &http.Server{
		Addr:              addr,
		Handler:           h.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	go func() {
		log.Printf("sec9-relay listening on %s", addr)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatalf("listen error: %v", err)
		}
	}()

	<-ctx.Done()
	log.Println("sec9-relay shutting down")

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		log.Printf("shutdown error: %v", err)
	}
}
