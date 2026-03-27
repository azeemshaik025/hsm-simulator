# HSM Simulator

A software-based Hardware Security Module simulator for Bitcoin and EVM chains. It generates cryptographic keys in memory, exposes an HTTP API for transaction signing and key info retrieval, and supports multi-sig admin recovery for both Bitcoin Taproot addresses and EVM smart-contract wallets. Intended for development, testing, and environments where a physical HSM is unavailable.

## Quick Start

```bash
cp Settings.example.toml Settings.toml
# Edit Settings.toml -- at minimum, change jwt_secret
cargo run
```

The server starts on the configured port (default `3001`). If admin recovery is disabled, you will be prompted to confirm before proceeding. If enabled, recovery information (public key, address, control block, script) is displayed at startup -- store it safely.

## Configuration

All configuration lives in `Settings.toml` (or pass `--config <path>`).

```toml
[server]
port = 3001
jwt_secret = "your-secret-at-least-32-chars-long"

[chains.btc]
network = "regtest"
rpc_url = "http://localhost:18443"  # Required for recovery mode

[chains.evm]
rpc_url = "http://localhost:8545"           # Required for recovery mode
contract_address = "0xYourContractAddress"  # Required for EVM recovery

[admin_recovery]
enabled = false
admin_public_keys = []
required_keys = 0
total_keys = 0
```

| Field | Description |
|-------|-------------|
| `server.port` | HTTP server port |
| `server.jwt_secret` | Shared secret for JWT authentication (must be at least 32 characters) |
| `chains.btc.network` | Bitcoin network: `bitcoin`, `testnet`, `signet`, `regtest` |
| `chains.btc.rpc_url` | Bitcoin RPC endpoint (required for recovery mode) |
| `chains.evm.rpc_url` | EVM RPC endpoint (required for recovery mode) |
| `chains.evm.contract_address` | EVMAccount contract address (required for EVM recovery) |
| `admin_recovery.enabled` | Enable multi-sig admin recovery |
| `admin_recovery.admin_public_keys` | List of x-only public keys (hex), length must equal `total_keys` |
| `admin_recovery.required_keys` | Number of admin signatures required for recovery (M-of-N) |
| `admin_recovery.total_keys` | Total number of admin keys (N) |

## Authentication

All endpoints except `/health` require a JWT Bearer token. The token is validated against `jwt_secret` using HS256 (the `jsonwebtoken` crate default).

Generate a token (example using Node.js):

```bash
node -e "console.log(require('jsonwebtoken').sign({sub:'hsm-client'}, 'change-me-to-a-secure-secret', {expiresIn:'1h'}))"
```

Or using any JWT library with this payload:

```json
{ "sub": "hsm-client", "exp": <unix_timestamp> }
```

Pass it in the `Authorization` header:

```
Authorization: Bearer <token>
```

## API Reference

All responses follow this envelope:

```json
{ "success": true, "data": { ... } }
{ "success": false, "error": "message" }
```

### GET /health

No authentication required.

```bash
curl http://localhost:3001/health
```

### POST /btc/sign

Sign a Bitcoin PSBT. Both fields are hex-encoded.

```bash
curl -X POST http://localhost:3001/btc/sign \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "psbt": "<hex-encoded-psbt>",
    "previous_outputs": "<hex-encoded-previous-outputs>"
  }'
```

Response:

```json
{ "success": true, "data": { "signature": "<hex-encoded-signed-psbt>" } }
```

### GET /btc/key-info

Returns the HSM's Bitcoin public key, Taproot address, and (if admin recovery is configured) the control block and recovery script.

```bash
curl http://localhost:3001/btc/key-info \
  -H "Authorization: Bearer $TOKEN"
```

Response:

```json
{
  "success": true,
  "data": {
    "public_key": "...",
    "address": "bcrt1p...",
    "control_block": "...",
    "script_hex": "..."
  }
}
```

### POST /evm/sign

Sign a message hash with the EVM key. The `message_hash` field is hex-encoded.

```bash
curl -X POST http://localhost:3001/evm/sign \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "message_hash": "<hex-encoded-32-byte-hash>"
  }'
```

Response:

```json
{ "success": true, "data": { "signature": "<hex-encoded-signature>" } }
```

### GET /evm/key-info

Returns the EVM address derived from the HSM's key.

```bash
curl http://localhost:3001/evm/key-info \
  -H "Authorization: Bearer $TOKEN"
```

Response:

```json
{ "success": true, "data": { "address": "0x..." } }
```

## Admin Recovery

When `admin_recovery.enabled` is `true`, the HSM constructs a Bitcoin Taproot address with a script-path spending condition and supports EVM smart-contract recovery. This allows a quorum of admin keys (`required_keys` of `total_keys`) to recover funds if the HSM is lost.

**Setup:**

1. Generate N x-only public keys (one per admin).
2. Add them as hex strings in `admin_public_keys`.
3. Set `required_keys` (M) and `total_keys` (N).

**At startup**, the HSM prints recovery information that must be stored securely:

- HSM Public Key
- Taproot Address
- Control Block (hex)
- Recovery Script (hex)

Without this information, the admin keys alone cannot recover funds.

**Recovery mode** starts a separate server with endpoints for constructing and broadcasting recovery transactions:

```bash
cargo run -- --mode recovery
```

**Recovery Endpoints:**

```
POST /recovery/{chain}/prepare     [JWT auth]  — Build unsigned recovery artifact
POST /recovery/{chain}/broadcast   [JWT auth]  — Broadcast signed recovery transaction
GET  /health                                   — Health check
```

### BTC Recovery Flow

1. `POST /recovery/btc/prepare` with `control_block_hex`, `script_hex`, `internal_public_key`, `utxos`, `destination_address`, `network`
2. Returns unsigned PSBT hex
3. Admins sign PSBT externally (k-of-n Schnorr signatures via script-path)
4. `POST /recovery/btc/broadcast` with `signed_tx_hex`
5. Returns txid

### EVM Recovery Flow

1. `POST /recovery/evm/prepare` with `target_address`, `calldata`, `chain_id`, `contract_address`
2. Returns EIP-712 `message_hash` for admins to sign
3. Admins sign hash externally (k-of-n ECDSA)
4. Client constructs and signs the full `executeWithAdmin()` transaction
5. `POST /recovery/evm/broadcast` with `signed_tx_hex` (RLP-encoded signed transaction)
6. Returns txid

## EVMAccount Contract

The Solidity smart contract for EVM recovery lives in `src/core/evm/contracts/`.

- **Dual-key wallet**: the HSM key handles normal operations; an admin multisig handles recovery.
- `executeWithHSM()` -- execute a transaction signed by the HSM key.
- `executeWithAdmin()` -- execute a recovery transaction signed by a quorum of admin keys.
- Uses **EIP-712 typed data signing** for structured, replay-safe authorization.

Run tests with Foundry:

```bash
cd src/core/evm/contracts
forge test
```

## Architecture

The codebase follows a hexagonal (ports and adapters) architecture. Domain logic lives in `core/` (Bitcoin account, EVM account, error types), with inbound port traits defined in `ports/`. The `service/` layer implements those traits and orchestrates domain operations. HTTP handlers, JWT middleware, and the Axum server are isolated in `adapters/http/`, keeping the core free of framework dependencies.

## Docker

Build and run:

```bash
docker build -t hsm-simulator .
docker run -p 3001:3001 hsm-simulator
```

To use a custom config, mount it into the container:

```bash
docker run -p 3001:3001 -v $(pwd)/Settings.toml:/app/Settings.toml hsm-simulator
```

Note: the default entrypoint runs `./hsm_simulator --non-interactive`, which reads `Settings.toml` from `/app`. Pass `--config <path>` to override.
