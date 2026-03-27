# HSM Simulator

A software HSM in Rust. It holds a private key in memory, signs Bitcoin and EVM transactions over HTTP, and forgets everything when you stop it.

## What's interesting here

**Bitcoin Taproot** — every address the HSM creates has two spending paths built into it:

- The HSM signs transactions directly using the key path. Normal day-to-day use.
- A set of admin keys can also spend through the script path — a multisig recovery condition hidden inside the same address. If the HSM is gone, the admins can still move the funds.

Both paths live in one address. From the outside, you can't tell the backup exists.

**EVM** — the same key derives an Ethereum account for signing transaction hashes. Solidity contract work (on-chain verification, multisig wallets) is next.

## Run it

```bash
cp Settings.example.toml Settings.toml  # set your api_key and recovery keys
cargo run
```

See `Settings.example.toml` for all config options. The server starts on port 3001 and prints recovery info at startup — save it.

## Tests

```bash
cargo test
```
