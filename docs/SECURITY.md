# Security Policy

SEC9 is an open-source portfolio and applied-cryptography engineering project following Kerckhoffs's principle: all source code and protocol specifications are public, and confidentiality relies solely on cryptographic keys.

## Audit Status

SEC9 uses standard, widely reviewed cryptographic primitives (`ml-kem`, `x25519-dalek`, `ed25519-dalek`, `chacha20poly1305`, `argon2`), **but has not undergone an independent formal cryptographic audit**. Do not rely on it for high-stakes operational security.

## Reporting Issues

If you discover a cryptographic or security flaw in the protocol, WASM core, Chrome extension, Mobile/Web PWA, or Go relay, please open a GitHub Security Advisory or issue with reproduction steps.
