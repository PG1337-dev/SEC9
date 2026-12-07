.PHONY: all wasm extension relay test test-rust test-go test-fe build run-relay clean

all: build

wasm:
	cd crates/crypto-wasm && wasm-pack build --target web --out-name crypto_wasm --no-opt --out-dir ../../extension/src/wasm

extension: wasm
	cd extension && npm run build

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
