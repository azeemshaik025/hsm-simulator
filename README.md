# HSM Simulator

A software HSM (Hardware Security Module) simulator written in Rust. It holds a private key in memory, exposes signing over HTTP, and demonstrates dual-path recovery for Bitcoin and Ethereum: everyday signing plus a separate admin recovery path (Taproot-style on Bitcoin, mirrored in a Solidity contract on Ethereum).

> **Testnets only.** Do not use generated keys or demo admin keys with real funds.

## Prerequisites

- **Rust** (`cargo`) — backend
- **Node.js** (`npm`) — web UI
- **Ethereum contract steps only:** Foundry (`forge`) and a Sepolia HTTPS RPC URL

## Run the simulator

1. **Config:** `cp Settings.example.toml Settings.toml` (example is fine for local testing).

2. **Start the server:** `cargo run` — exposes the signing API on `http://localhost:3001` and the recovery API on `http://localhost:5051`. The web app defaults to these URLs (override with `NEXT_PUBLIC_HSM_URL` / `NEXT_PUBLIC_RECOVERY_URL` if needed).

3. **Start the UI** (another terminal):

   ```bash
   cd frontend && npm install && npm run dev
   ```

4. Open [http://localhost:3000](http://localhost:3000) and enter the API key from `Settings.toml` (default `test-api-key`).

---

## Bitcoin (testnet)

### Send (normal use)

Use this when the app shows your keys and **Send**, not the recovery screen.

1. Copy the Bitcoin receive address from the app.
2. Fund it from the [Testnet4 faucet](https://mempool.space/testnet4/faucet) and wait for confirmation.
3. In **Send**, enter a testnet destination address and amount, then submit.

### Recovery (without the HSM)

The recovery screen appears after a **restart** once you’ve already used a session: each start creates a new session and marks the previous one as needing recovery.

1. Fund the address and optionally send a normal transaction (see above).
2. **Restart the simulator** (`cargo run` again), refresh the app, and sign in. You should see **Recovery required**.
3. While that screen is open, new sends are blocked until you finish recovery or tap **Nothing to recover** if the balance is zero.

**Steps**

1. Paste the demo admin keys from `Settings.example.toml` (must match `recovery_public_keys` in `Settings.toml`):

   ```json
   [
     "0000000000000000000000000000000000000000000000000000000000000001",
     "0000000000000000000000000000000000000000000000000000000000000002",
     "0000000000000000000000000000000000000000000000000000000000000003"
   ]
   ```

2. Set a destination address → **Begin recovery** → **Sign** for each admin in order → **Submit recovery transaction**.

---

## Ethereum (Sepolia)

The optional contract is tied to whatever Ethereum address the simulator shows **at deploy time**. Restarting generates a new key, so **avoid restarting** after deploy if you want a clean “normal send” test; otherwise redeploy for the new address.

### Deploy the contract (once)

1. With the simulator running, get the HSM Ethereum address:

   ```bash
   curl -H "Authorization: Bearer test-api-key" http://localhost:3001/evm/key-info
   ```

   Use your API key if you changed it.

2. Deploy:

   ```bash
   cd src/core/chains/evm/contracts
   export HSM_KEY=0x<address from above>
   forge script script/Deploy.s.sol \
     --rpc-url <sepolia-https-url> \
     --private-key <deployer-key> \
     --broadcast -vvvv
   ```

3. Add the deployed address to `Settings.toml`:

   ```toml
   [[chains]]
   chain_type = "evm"
   contract_address = "0x<deployed>"
   timelock_seconds = 120
   ```

4. **Restart once** to load `contract_address`. Expect address/key mismatch if you restart again—redeploy if you need them aligned.

### Send (normal use)

In **Send**, pick chain and token, enter amount, and add a **broadcaster** key when asked (pays gas in the browser only).

### Recovery (admins)

Open the recovery screen (same as Bitcoin: **restart** after a session if it doesn’t show). Expand **EVM Contract Recovery**, fill contract/recipient/amount, paste the three demo admin keys (same JSON as Bitcoin), add a broadcaster key, then run propose → wait ~2 min (demo timelock) → execute.

> **Note — `cancelAdminProposal`:** The `EVMAccount` contract also includes a `cancelAdminProposal` function. It allows an admin to cancel a pending admin-change proposal before the timelock expires; the caller must supply an HSM signature over a `CancelProposal(bytes32 requestId)` EIP-712 typed struct so that only the live HSM can authorize the cancellation. This function is present in the contract for completeness but is not currently exposed through the simulator UI. If you need to invoke it, call it directly via a contract interaction tool (e.g., `cast send`, ethers.js, viem, etc.).

---

## Configuration (reference)

```toml
[server]
port = 3001
recovery_port = 5051
api_key = "your-api-key"

[[chains]]
chain_type = "btc"
recovery_public_keys = ["<64-char hex x-only pubkey>", ...]
required_keys = 2          # must be more than half of the listed keys

[[chains]]
chain_type = "evm"
# contract_address = "0x..."
# timelock_seconds = 120
```

Each start generates new HSM keys. If `sessions.json` has a pending recovery, signing returns **503** until recovery is done or dismissed.

If you configure **only** an `evm` chain (no `btc` block), sessions still rotate on each start: the recovery screen lists the previous HSM Ethereum address and **EVM Contract Recovery**; there is no Bitcoin Taproot data for that session.

## API reference

**Signing API** `http://localhost:3001` — header: `Authorization: Bearer <api_key>`

| Method | Path            | Purpose                                                                                          |
| ------ | --------------- | ------------------------------------------------------------------------------------------------ |
| GET    | `/health`       | Health                                                                                           |
| GET    | `/btc/key-info` | Bitcoin key material                                                                             |
| POST   | `/btc/sign`     | Sign PSBT (hex). Response `signature` is the **hex raw signed transaction**.                     |
| GET    | `/evm/key-info` | Ethereum address + optional contract                                                             |
| POST   | `/evm/sign`     | Sign 32-byte hash (hex). Response `signature` is the **hex signature** for the caller to attach. |

**Recovery API** `http://localhost:5051` — same header

| Method | Path                       | Purpose                  |
| ------ | -------------------------- | ------------------------ |
| GET    | `/sessions`                | List sessions            |
| GET    | `/sessions/{id}`           | One session              |
| PATCH  | `/sessions/{id}/recovered` | Mark recovery complete   |
| POST   | `/recovery/btc/prepare`    | Bitcoin recovery tx data |
| POST   | `/recovery/evm/prepare`    | EVM hashes / calldata    |

`POST /recovery/evm/prepare` example body:

```json
{
  "contract_address": "0x...",
  "to": "0x...",
  "calldata": "",
  "value_wei": "1000000000000000000",
  "admin_signatures": ["<hex>", "<hex>"],
  "chain_id": 11155111
}
```

Response includes `eip712_hash`, `propose_calldata`, `execute_calldata`.

## Tests

```bash
cargo test
```

## Troubleshooting

| Issue                         | Try                                                                        |
| ----------------------------- | -------------------------------------------------------------------------- |
| No recovery screen            | Restart the simulator after you’ve already used a session.                 |
| Send fails / 503              | Complete or skip recovery first.                                           |
| Bitcoin recovery rejects keys | `Settings.toml` must match the keys from when that session was created.    |
| EVM contract “wrong” HSM      | Don’t restart after deploy, or redeploy for the current address.           |
| Header shows Offline          | Ensure the signing API is on port **3001** (or set `NEXT_PUBLIC_HSM_URL`). |
