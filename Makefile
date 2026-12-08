.PHONY: all wasm extension pwa relay test test-rust test-go test-fe e2e build zip-cws run-relay clean

all: build

wasm:
	cd crates/crypto-wasm && wasm-pack build --target web --out-name crypto_wasm --no-opt --out-dir ../../packages/crypto/wasm

extension: wasm
	npm run build:extension

pwa: wasm
	VITE_DEFAULT_RELAY_URL=$${VITE_DEFAULT_RELAY_URL:-wss://relay.sec9.app/ws} npm run build:pwa

zip-cws: wasm
	VITE_DEFAULT_RELAY_URL=$${VITE_DEFAULT_RELAY_URL:-wss://relay.sec9.app/ws} npm run build:extension
	rm -f sec9-chrome-web-store.zip
	cd apps/extension/dist && zip -r ../../../sec9-chrome-web-store.zip .
	@echo "Ready to upload: sec9-chrome-web-store.zip"

relay:
	cd relay && go build -o bin/relay ./cmd/relay

build: wasm extension pwa relay

test-rust:
	cargo test --workspace

test-go:
	cd relay && go test -race -v ./...

test-fe:
	npm test

e2e: build
	npm run test:e2e

test: test-rust test-go test-fe

run-relay:
	cd relay && go run ./cmd/relay

clean:
	rm -rf target packages/crypto/wasm apps/extension/dist apps/pwa/dist relay/bin sec9-chrome-web-store.zip
