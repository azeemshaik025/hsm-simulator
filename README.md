# HSM Simulator

A software HSM in Rust. It holds a private key in memory, signs Bitcoin and EVM transactions over HTTP, and forgets everything when you stop it.

## What's interesting here

**Bitcoin Taproot** — every address the HSM creates has two spending paths built into it:

- The HSM signs transactions directly using the key path. Normal day-to-day use.
- A set of admin keys can also spend through the script path — a multisig recovery condition hidden inside the same address. If the HSM is gone, the admins can still move the funds.

Both paths live in one address. From the outside, you can't tell the backup exists.

**EVM** — the same key derives an Ethereum account for signing transaction hashes. Solidity contract work (on-chain verification, multisig wallets) is next.

## Run it

**1. Configure**

```bash
cp Settings.example.toml Settings.toml
```

Edit `Settings.toml` — set your `api_key` and the `recovery_public_keys` / `required_keys` for your admin set. `Settings.example.toml` ships with demo keys for local testing; replace them with your own x-only public keys (32-byte hex) before using on mainnet.

**2. Start the HSM**

```bash
cargo run
```

See `Settings.example.toml` for all config options. Two servers start on every run:

- **HSM server** (default port 3001) — handles signing and key-info requests.
- **Recovery server** (default port 3002) — exposes session state to the frontend.

If a recoverable session is waiting when the HSM starts, a `WARN` is printed to the terminal and all `/btc/sign` and `/evm/sign` requests return `503 Service Unavailable` until that session is marked as recovered.

## Recovery flow

Sessions are tracked in `sessions.json`. At most one session is ever in the `recoverable` state at a time — when a new session is created, any existing recoverable session is trimmed and the just-displaced active session becomes the single recoverable one.

The frontend at `http://localhost:3000` handles recovery inline on the main page (`/`):

- When a recoverable session is detected, the main page replaces the normal signing UI with a recovery panel.
- Once recovery is complete the normal signing UI reappears automatically — no page reload required.
- There is no separate `/recovery` route.

## Tests

```bash
cargo test
```
