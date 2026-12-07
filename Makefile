.PHONY: all wasm extension relay test test-rust test-go test-fe build zip-cws run-relay clean

all: build

wasm:
	cd crates/crypto-wasm && wasm-pack build --target web --out-name crypto_wasm --no-opt --out-dir ../../extension/src/wasm

extension: wasm
	cd extension && npm run build

zip-cws: wasm
	cd extension && VITE_DEFAULT_RELAY_URL=$${VITE_DEFAULT_RELAY_URL:-wss://sec9-relay.fly.dev/ws} npm run build
	rm -f sec9-chrome-web-store.zip
	cd extension/dist && zip -r ../../sec9-chrome-web-store.zip .
	@echo "Ready to upload: sec9-chrome-web-store.zip"

relay:
	cd relay && go build -o bin/relay ./cmd/relay

build: wasm extension relay

test-rust:
	cargo test --workspace

test-go:
	cd relay && go test -race -v ./...

test-fe:
	cd extension && npm test

test: test-rust test-go test-fe

run-relay:
	cd relay && go run ./cmd/relay

clean:
	rm -rf target extension/dist extension/src/wasm relay/bin
