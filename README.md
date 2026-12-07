# SEC9

Минималистичный 1-на-1 защищённый текстовый мессенджер в формате Chrome Extension (Manifest V3) с гибридной постквантовой криптографией на Rust → WebAssembly и «слепым» Go-релеем без базы данных.

> **Важно:** учебный и портфолийный проект с открытым протоколом. Криптография построена на стандартных проверенных примитивах, но независимого внешнего криптоаудита проект не проходил. Подробности и границы модели угроз — в [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) и [docs/SECURITY.md](docs/SECURITY.md).

## Архитектура

- **Криптоядро (`crates/crypto-core` + `crates/crypto-wasm`):** чистый Rust, компилируется в WebAssembly.
  - Гибридный постквантовый обмен ключами: `X25519` + `ML-KEM-768` (FIPS 203) + подписи `Ed25519` (`verify_strict`).
  - Сессия: `Double Ratchet` (KDF-ratchet + X25519 DH-ratchet), `ChaCha20-Poly1305` AEAD, бакет-паддинг `256 / 1024 / 4096` байт.
  - Локальный Vault: `Argon2id` (`64 MiB, t=3, p=1`) → `VaultKey` (живёт только в линейной памяти WASM) → `XChaCha20-Poly1305` в IndexedDB.
- **Chrome Extension MV3 (`extension/`):** Preact + TypeScript + Vite.
  - Работает в `chrome.sidePanel`, нулевые `host_permissions`, без Content Script.
  - Atomic Outbox в IndexedDB (защита от повторного использования nonce), `navigator.locks` против одновременного открытия в двух окнах.
  - Три темы (`Soft Neon`, `Matrix Green`, `E-Ink Mono`), процедурный Web Audio синтезатор «о-оу!», 1-шаговые инвайты `s9://...` и сверка Safety Number.
- **Go Blind Relay (`relay/`):** stateless WebSocket-маршрутизатор без БД.
  - Разделение прав `read_cap` / `mailbox_id = SHA256(read_cap)`, ограниченный in-memory ring buffer (50 сообщений/ящик, TTL 24ч, общий лимит 64 MB), rate-limit по IP.

## Структура репозитория

```text
.
├── crates/
│   ├── crypto-core/     # Чистый Rust: PQ-handshake, Double Ratchet, Vault, Safety Number
│   └── crypto-wasm/     # Тонкий wasm-bindgen фасад для браузера
├── extension/           # Chrome Extension MV3 (Side Panel, Preact + TS + Vite)
├── relay/               # Go Blind Relay (WSS/WS, ringbuf, ratelimit, Dockerfile)
├── docs/                # ARCHITECTURE.md, PROTOCOL.md, THREAT_MODEL.md, SECURITY.md
└── Makefile             # Единые команды сборки и тестирования
```

## Быстрый старт (локально)

```bash
# 1. Прогнать все тесты (Rust, Go, TS)
make test

# 2. Собрать WASM и Chrome-расширение
make build

# 3. Запустить локальный Go-релей (ws://localhost:8080/ws)
make run-relay
```

Затем открой `chrome://extensions`, включи **Developer mode**, нажми **Load unpacked** и выбери папку `extension/dist`.

## Документация

- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — компоненты, потоки данных, MV3 и Atomic Outbox
- [docs/PROTOCOL.md](docs/PROTOCOL.md) — бинарный формат транскрипта, HKDF-метки, Double Ratchet, wire-протокол релея
- [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) — модель угроз STRIDE и явные границы v1
- [docs/SECURITY.md](docs/SECURITY.md) — политика безопасности и честный дисклеймер
