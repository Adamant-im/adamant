# Upgrading to v0.11.0

This page summarizes breaking changes, configuration migrations, and operational updates introduced in ADAMANT Node `v0.11.0`. The patch releases `v0.11.3`, `v0.11.2`, and `v0.11.1` are listed first.

## v0.11.3 Patch Release

`v0.11.3` keeps block processing moving after a cause-5 fork and keeps forging scheduled when a native PostgreSQL connect finishes after the pool timer. It also replaces three default seed peers that have moved or gone offline, and updates vulnerable dependencies that have a compatible patched release ([#320](https://github.com/Adamant-im/adamant/issues/320), [#317](https://github.com/Adamant-im/adamant/issues/317), [#323](https://github.com/Adamant-im/adamant/issues/323)).

- **Who should upgrade**: every node, forging nodes first. Nodes on `v0.10.x`, `v0.11.0`, `v0.11.1`, or `v0.11.2` can go straight to `v0.11.3`; all `v0.11.0` migration steps below still apply.
- **Compatibility**: no consensus, serialization, fee, activation-height, peer rate-limit, chat validation, or SQL schema change. A `v0.11.3` node accepts and rejects exactly the same blocks as `v0.10.x` and earlier `v0.11.x` nodes.
- **Upgrade**: pull this version, run `npm ci --omit=dev`, then a graceful restart. If the native PostgreSQL driver fails to load after `npm ci`, rebuild `node_modules/libpq` for the active Node.js version (see `AGENTS.md`).
- **Encrypted forging**: after the restart, unlock encrypted delegates again with `npm run adm-node -- forging unlock`.
- **Verification**: the node keeps syncing and forging. A cause-5 fork replaces the local tip with the earlier block instead of stopping block processing. `npm run adm-node -- forging status` shows the time of the last completed forging iteration.

### Default seed peers

The shipped `peers.list` now uses the hosts that answer mainnet `GET /peer/height`:

- `195.26.255.137:36666` replaces `138.201.152.191:43998`
- `159.69.31.136:36666` replaces `95.216.114.252:36666`
- `147.93.131.80:36666` replaces `5.104.87.219:36666`

An existing `config.json` keeps its own `peers.list`. Copy the new entries only if the node still lists the old addresses. Public node URLs are unchanged.

### Fork recovery and forging

- A cause-5 rollback reads the parent block outside the public and peer database queue, before any balance write. A missing, failed, or timed-out parent read leaves the current tip in place. Writes stay serialized, and a stalled rollback logs whether it is waiting, reading, or mutating ([#317](https://github.com/Adamant-im/adamant/issues/317)).
- The native PostgreSQL driver no longer closes a client that is still connecting when the pool checkout timer fires. Each new native client still receives the configured libpq `connect_timeout`. A forging iteration that does not finish is logged and is not started a second time. Forging status includes `lastForgeCompletedAt` and `forgeIterationStartedAt` ([#323](https://github.com/Adamant-im/adamant/issues/323)).

### Dependencies

Production install now resolves `engine.io` `6.6.13`, which fixes the Socket.IO denial-of-service advisories in `engine.io` `6.6.12` and earlier. Development tooling also moves to `cross-spawn` `7.1.2`, `glob` `14.0.6`, and `minimatch` `11.0.13`.

`npm audit` still reports three low findings for `elliptic`, `bitcore-lib`, and `bitcore-mnemonic`. `elliptic` has no patched release, and the audit's suggested `bitcore-mnemonic@0.14.0` is a breaking downgrade of the mnemonic library used for account derivation. This release keeps `bitcore-mnemonic` `10.10.7`.

## v0.11.2 Patch Release

`v0.11.2` fixes how a node keeps its unconfirmed (`u_*`) account state in step with block application. On mainnet a delegate registration from the transaction pool was applied in the middle of a block. That corrupted the delegate's account row, and the node stopped syncing on the next block ([#313](https://github.com/Adamant-im/adamant/issues/313)). The release also removes the legacy HTTP API paths that took passphrases ([#310](https://github.com/Adamant-im/adamant/issues/310)).

- **Who should upgrade**: every node, forging nodes first. Nodes on `v0.10.x` or `v0.11.0` can go straight to `v0.11.2`; all `v0.11.0` migration steps below still apply.
- **Compatibility**: no consensus, serialization, fee, activation-height or SQL schema change. A `v0.11.2` node accepts and rejects exactly the same blocks as `v0.10.x` and `v0.11.x` nodes, so the network can upgrade node by node. HTTP API clients should check the breaking changes below.
- **Upgrade**: `npm ci --omit=dev`, then a graceful restart. If the native PostgreSQL driver fails to load after `npm ci`, rebuild `node_modules/libpq` for the active Node.js version (see `AGENTS.md`).
- **Encrypted forging**: after the restart, unlock encrypted delegates again with `npm run adm-node -- forging unlock`.
- **Verification**: the node keeps syncing and forging after restart. No `Failed to undo unconfirmed list` or `Unconfirmed transaction state requires recovery` errors appear in the log.

### Breaking HTTP API Changes: Client-Side Signing Only

The node no longer accepts passphrases. Every transaction must be signed by the client.

- **Removed routes.** These undocumented routes now answer like any unknown route: `PUT /api/signatures`, `GET /api/signatures/fee` (use `GET /api/blocks/getFees`), `PUT /api/multisignatures`, `POST /api/multisignatures/sign`, `GET /api/multisignatures/pending`, `GET /api/multisignatures/accounts`, `GET /api/transactions/multisignatures`, `GET /api/transactions/multisignatures/get`, `GET /api/accounts/getAllAccounts` (`DEBUG` builds only), and the DApp listings `GET /api/dapps`, `/api/dapps/get`, `/api/dapps/search` and `/api/dapps/categories`.
- **Rejected request fields.** `POST /api/transactions`, `/api/transactions/process`, `/api/chats/process`, `/api/states/store`, `/api/accounts/delegates` and `/api/delegates` reject a request that contains `secret`, `secondSecret` or `multisigAccountPublicKey`, with `Transactions must be signed by the client; secret, secondSecret and multisigAccountPublicKey are not accepted`.
- **Second-signature accounts.** They no longer send `secondSecret`. A transaction that carries a valid `signSignature` is accepted; one without it is still rejected.
- **`POST /api/transactions`** now publishes every transaction type and answers every request. A request without a `transaction` object fails with `Missing transaction`; an unknown type fails with `Unknown transaction type <type>`.

**Consensus impact:** none. Transaction types 1 and 4 to 7 stay valid with unchanged validation, serialization, fees, IDs and signatures. Multisignature signatures still propagate over `/peer/signatures`.

### Unconfirmed State Fixes

- Block application, the transaction pool fill, expiry and the sync-time undo/apply of unconfirmed transactions now run under one lock, so a queued transaction can no longer be applied in the middle of a block ([#313](https://github.com/Adamant-im/adamant/issues/313)).
- Unconfirmed delegate registrations no longer write the confirmed `isDelegate`/`username` fields.
- Expired unconfirmed transactions are undone before they leave the pool, and sync no longer undoes pooled transactions twice, so the `u_*` mirror in `mem_accounts` stays consistent until restart.
- If a storage failure leaves an unconfirmed write uncertain, the node drains balance processing and exits with a failure status. A restart restores the unconfirmed mirror from the confirmed state.
- Startup now also resets the unconfirmed vote and multisignature tables (`mem_accounts2u_delegates`, `mem_accounts2u_multisignatures`) to the confirmed ones. Before, pending votes from the last run could stay in the unconfirmed state after a restart.
- When a transaction in a block fails its unconfirmed apply, the node still applies the block, as earlier versions do, and then resets the unconfirmed state from the confirmed one before it re-applies the pool.
- A forging delegate leaves pooled transactions that fail verification out of its block, instead of forging a block that its own checks then refuse.

### Documentation and Dependencies

- The Java examples now generate a BIP-39 passphrase and derive keys as ADAMANT does, fix the address and short-recipient encoding, and include test vectors. The previously published example key is public: never send funds to `U608202877917124896` or to the test-vector address.
- Dependencies are updated within their major versions, including `sodium-native` 5.2.2, `z-schema` 12.8.0 and `express-rate-limit` 8.7.5. `js-nacl` is no longer a dependency.

## v0.11.1 Patch Release

`v0.11.1` fixes a `v0.11.0` regression in which the node made no outbound WebSocket peer connections. The startup logs repeated `No suitable peers found for WebSocket connections` with `connectedPeers: 0` ([#306](https://github.com/Adamant-im/adamant/issues/306)). The node still synchronized over HTTP and inbound WebSocket connections, but real-time block and transaction push over outbound WebSocket did not work.

- **Who should upgrade**: every node running `v0.11.0`. Nodes upgrading from `v0.10.x` should go straight to `v0.11.1`; all `v0.11.0` migration steps below still apply.
- **Compatibility**: no consensus, serialization, configuration, SQL, or API changes. Upgrade with `npm ci --omit=dev` and a graceful restart.
- **Encrypted forging**: after the restart, unlock encrypted delegates again with `npm run adm-node -- forging unlock`.
- **Verification**: within a few minutes of startup, the log should show `ws-node-client | Connecting to WebSocket peer ws://… {"direction":"outbound"}` lines instead of the `No suitable peers found` warning.

## Breaking HTTP API Changes

### Removed Legacy Forging and DApp Runtime Control APIs

Starting in `v0.11.0`, the node no longer exposes:

- Legacy forging HTTP control routes: `enable`, `disable`, `status`, `enableAll`, and `disableAll`.
- Legacy DApp runtime and server-side signing routes: install, launch, stop, uninstall, state-inspection, server-side signing/withdrawal, dynamic per-DApp routes, and DApp peer runtime routes.

**Migration and consensus impact:**

- **Forging**: Configure delegates solely via `forging.secret` in `config.json`. Changing the configured delegate set requires editing `config.json` and performing a graceful restart (waiting for `Cleaned up successfully`). Legacy `forging.access` (`whiteList`) remains loadable in existing configs for upgrade compatibility and is ignored.
- **DApp transactions (types 5, 6, and 7)**: Consensus behavior is **unchanged** — DApp registration (`type 5`), in-transfer (`type 6`), and out-transfer (`type 7`) keep their exact validation, serialization, fees, apply/undo, and replay rules. Clients must sign those transactions locally and submit them through the standard transaction API (`POST /api/transactions`). Existing `dapp` blocks (`masterrequired`, `masterpassword`, `autoexec`) in older `config.json` files remain loadable and are ignored.

### Strict `and:`-Only Filter Validation on States, Chats, and Chatrooms

On `/api/states/get` (`GET` and `POST`), `/api/chats/get`, and `/api/chatrooms/*`:

- All filters combine exclusively with `AND`.
- `and:`-prefixed field names (for example `and:senderId`, `and:key`, `and:type`) are accepted and normalized to the plain field name.
- `or:`-prefixed filters are now **rejected** with `OR filters are not supported` instead of being silently ignored.
- Unknown query fields (including passing `userId` as a query parameter on `/api/chatrooms/{address}`) and conflicting values between plain and `and:`-prefixed names (for example `senderId=U...&and:senderId=U...` with different addresses) are now **rejected**.

See [Transactions Query Language](/api/transactions-query-language.md#combine-filters-and-options).

## Operator Configuration Migrations

### Node.js and npm Requirements

- Required Node.js runtime: `22.22.2+` on the `22.x` line, or `24.15.0+` (`package.json` `engines.node: ^22.22.2 || >=24.15.0`). Node.js `24.0.0–24.14.x` is not supported for the development toolchain.
- Install dependencies strictly from the reviewed lockfile (`npm ci --omit=dev` for production operators, `npm ci` for development).
- See [Installation](./installation.md#requirements).

### Anti-Abuse Limits (`max: 0` Migration)

`v0.11.0` enables production HTTP and WebSocket anti-abuse limits by default in `config.default.json`:

- Public REST (`/api/*`): aggregate cap `15300`/min with per-class caps `status` (`12000`), `read` (`3000`), and `publish` (`300`).
- Peer HTTP (`/peer/*`): aggregate cap `44000`/min with per-class caps `status` (`20000`), `sync` (`12000`), and `broadcast` (`12000`), fixed HTTP `429` status, and mixed-version negotiation via `X-Adamant-Rate-Limit: 1`. Note that in `v0.11.0`, `/peer/*` requests omitting `X-Adamant-Rate-Limit: 1` are skipped for mixed-version rollout compatibility with `v0.10.x` peers — hostile clients omitting that header are not throttled in-node, so enforce outer rate limits on `/peer/*` at your reverse proxy or firewall (see [Security Recommendations](./security.md#node-exposure)).
- Client WebSocket (`wsClient.limits`) and Node WebSocket (`wsNode`): active and pending connection pools, connection-attempt windows, per-socket subscription caps, subscription rate windows, and peer event caps.

**Action required for existing configs:**

- If your existing `config.json` still contains `api.options.limits` or `peers.options.limits` with `max: 0`, the node keeps that surface **disabled** and logs a warning at startup.
- Delete the `api.options.limits` and `peers.options.limits` blocks from `config.json` to inherit the full `v0.11.0` defaults (including per-class `routes`), or explicitly configure `limit` above `0`.
- Review `trustProxy`: enable it only when the node is reachable exclusively through one immediate reverse proxy (rightmost `X-Forwarded-For` hop). See [Configuration — Server Configuration](./configuration.md#server-configuration).

### Optional Encrypted Delegate Passphrases

Operators can now encrypt `forging.secret` entries with an operator password (`admnode-enc-v1.`, AES-256-GCM + scrypt) using `npm run adm-node -- forging encrypt`.

- Plaintext passphrases continue to work unchanged.
- Before switching to encrypted secrets, verify the node directory is not group- or world-writable (`chmod g-w,o-w /home/adamant/adamant`).
- Set up local lock-state monitoring ([Monitoring](./monitoring.md)) and include `npm run adm-node -- forging unlock` in every planned restart runbook.

## Reliability and Operational Improvements

- **Hardened installers and repair script**: Run `tools/install_node.sh`, `tools/install_node_centos.sh`, and `tools/fix_node.sh` from a verified Git checkout; snapshot restores require an independently trusted SHA-256 checksum file, and `fix_node.sh` verifies the snapshot before dropping the database by default.
- **Bounded peer probing and peer-table limits**: New `peers.options` controls (`updateConcurrency`, `probeSpacingMs`, `maxProbeTargets`, `unverifiedProbeLimit`, exponential backoff/eviction, and per-IP/per-subnet caps).
- **PostgreSQL connection recovery**: Pool connect timeout (10s), TCP keepalive (10s for pure-JS driver), and post-migration query timeout (300s) prevent stuck queues after dropped database connections; coordinated graceful shutdown before planned DB restarts remains recommended.
- **Mem-table checkpoint height validation**: Checkpoint creation validates block heights to prevent persisting state ahead of the checkpoint block.
- **WebSocket peer rotation**: Outbound WebSocket teardown consistently resets `syncProtocol` during peer rotation.
