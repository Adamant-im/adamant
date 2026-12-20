# Monitoring

Monitoring a forging or public ADAMANT node combines local process/lock-state checks with independent public blockchain checks. This guide covers the ready-to-use Zabbix assets shipped in [`tools/zabbix/`](https://github.com/Adamant-im/adamant/tree/dev/tools/zabbix).

## Forging Lock State Monitoring

The ADAMANT node intentionally does **not** expose local forging lock state through public HTTP or peer APIs. When using [encrypted delegate passphrases](./configuration.md#encrypted-delegate-passphrases), every planned or unattended restart leaves encrypted delegates locked until an operator runs `npm run adm-node -- forging unlock`.

Monitor local lock state over the owner-only Unix control socket (`0600` inside a `0700` directory) using a Zabbix agent `UserParameter`.

The underlying node command prints one JSON line containing no delegate addresses or public keys:

```sh
/usr/bin/node /home/adamant/adamant/tools/adm-node.js \
  forging status --json \
  --socket /home/adamant/adamant/.run/control-36666.sock \
  --timeout 2000
```

Example output:

```json
{"state":"locked","encrypted":3,"encryptedLoaded":0,"plaintext":0,"invalidEncrypted":0,"loadedKeypairs":0,"lastForgeCompletedAt":null,"forgeIterationStartedAt":null}
```

- Run the command as the node service user. The CLI verifies that the socket and its parent directory belong to that user and are not group- or world-writable.
- Use absolute binary and script paths instead of `npm run`, because `npm` may print extra output that breaks single-line JSON parsing.
- The standalone CLI exits with `0` on a valid response and non-zero on missing socket, timeout, or malformed output. The Zabbix wrapper script converts those local errors into a deterministic `{"state":"unavailable",...}` JSON payload while suppressing stderr.

## Privilege Boundary and Installation

The `tools/zabbix/` directory provides:

- `adm-forging-status` — fixed-allowlist wrapper script
- `zabbix-adamant-forging.sudoers` — exact `sudoers` rules (no wildcards)
- `userparameter_adamant_forging.conf` — Zabbix agent `UserParameter`
- `template_adamant_forging.yaml` — Zabbix 7.0+ template for local forging lock state
- `template_adamant_delegate_outcome.yaml` — Zabbix 7.0+ template for public missed-block / productivity monitoring

Setup steps:

1. Edit `tools/zabbix/adm-forging-status` so it contains only the node instances running on that host. Replace example usernames, interpreter paths, repository paths, ports, and socket paths with the exact values from your running PM2/systemd processes. (The default socket path `<node checkout>/.run/control-<port>.sock` does not depend on `TMPDIR`, `XDG_RUNTIME_DIR`, systemd `PrivateTmp`, or shell environment.)
2. Install the wrapper as a root-owned executable:

   ```sh
   sudo install -o root -g root -m 0755 \
     tools/zabbix/adm-forging-status /usr/local/bin/adm-forging-status
   ```

3. Install exact matching commands into `/etc/sudoers.d/zabbix-adamant-forging` (remove rules for unused instances and never use wildcards), and validate with `visudo`:

   ```sh
   sudo visudo -cf /etc/sudoers.d/zabbix-adamant-forging
   ```

   On hosts where `sudo` is `sudo-rs` (the default since Ubuntu 25.10; check with `sudo --version`), remove the `Defaults:zabbix !requiretty` line first. `sudo-rs` rejects it as `unknown setting: 'requiretty'`, and it does not require a TTY anyway.

   If the node runs under an nvm-managed Node.js, use the absolute interpreter path (for example `/home/adamant/.nvm/versions/node/v24.22.3/bin/node`) in both the wrapper and the `sudoers` rule, and update both together whenever the Node.js version changes.

4. Copy `tools/zabbix/userparameter_adamant_forging.conf` into the Zabbix agent include directory. Keep `UnsafeUserParameters=0` (the default); the wrapper rejects any instance name outside its fixed allowlist.
5. Reload the Zabbix agent and verify execution as the agent account:

   ```sh
   sudo -u zabbix /usr/local/bin/adm-forging-status mainnet
   ```

::: warning Do not broaden group or Docker privileges
Do not add the `zabbix` account to the node user's group or to the `docker` group (Docker group membership is root-equivalent). For containerized nodes, place a separate root-owned wrapper behind an exact `sudoers` rule running one fixed `docker exec -u <node-user> <container> node ...` command — never derive container names, users, paths, or commands from a Zabbix item argument.
:::

## Transport Security

Use Zabbix agent-to-server PSK or TLS certificate encryption on hosts that forge. Although the JSON payload omits delegate addresses and public keys, it still reveals whether the host carries encrypted delegate keys and whether forging is currently locked.

## Local Forging State Template

Import `tools/zabbix/template_adamant_forging.yaml` into Zabbix 7.0 LTS or newer and link it only to hosts expected to forge.

It defines:

- Master passive agent item `adm.forging.status[{$ADM.FORGING.INSTANCE}]` with a 5-second item timeout
- Dependent count items (`encrypted`, `encryptedLoaded`, `plaintext`, `invalidEncrypted`, `loadedKeypairs`)
- Numeric state mapping: `loading=0`, `disabled=1`, `unlocked=2`, `partial=3`, `locked=4`, `unavailable=5`
- Triggers for `locked`, `loading`, invalid encrypted entries, `unavailable`, and plaintext secret reminders

Operational notes:

- Set `{$ADM.FORGING.INSTANCE}` to an allowlisted wrapper name (default: `mainnet`).
- `loading` distinguishes startup rebuild/synchronization from an unresponsive node (`unavailable`). `nodata()` is kept only for when the agent itself sends no value.
- Per-item timeouts apply to Zabbix agents 7.0+. On pre-7.0 agents, set `Timeout=5` or higher in `zabbix_agentd.conf` so the item does not flap to unsupported on busy hosts.
- State triggers use `min()`/`max()` over their windows so every sample in the window must match. Test triggers once after import (for example with `zabbix_sender` against a trapper copy of the master item).
- Add a trigger dependency from the `unavailable` trigger to your host's ADAMANT node availability trigger to avoid duplicate alerts when a node is intentionally stopped.

## End-to-End Delegate Outcome Check

Lock state explains why local forging might miss blocks; public chain data measures actual block production. Import `tools/zabbix/template_adamant_delegate_outcome.yaml` on a **separate logical Zabbix host** (not the forging-node host) and set:

- `{$ADM.PUBLIC.API}` — base URL of a trusted public ADAMANT node (for example `https://node.example.com`)
- `{$ADM.DELEGATE.PUBLIC_KEY}` — the delegate's public key

The template queries the generic active-delegate list and filters for the configured delegate inside Zabbix preprocessing, so the public node never receives a query naming the watched delegate. It alerts when:

- the delegate misses `{$ADM.DELEGATE.MISSED.MAX}` (default `2`) or more blocks within `{$ADM.DELEGATE.MISSED.WINDOW}` (default `35m`, the 30 minutes of interest plus one 5-minute poll interval). A single missed block, for example during a planned restart, does not alert;
- no valid outcome payload arrives for `{$ADM.DELEGATE.NODATA}` (default `1h`): API failure, invalid response, or the delegate leaving the active list. All delegate hosts usually share one public API, so a shorter window turns one API outage into an alert per delegate.

How the missed-block trigger counts:

- It sums the change between consecutive polls of the lifetime `missedblocks` counter (item `adm.delegate.missedblocks.change[...]`), so it needs no baseline sample at the window boundary. Misses are attributed to the poll that observed them: two misses recorded 28 minutes apart are observed at most one poll interval apart, which the extra 5 minutes of the default window cover.
- The counter is not monotonic. A round rollback can lower it and the replay restores it. The decrease and the restoration cancel in the sum, so `100 → 99 → 100 → 101` counts as one new miss. Only the net change over the window counts. A rollback that is never restored hides one real miss for as long as it stays in the window; this is accepted because rollbacks are rare.
- After a polling gap (Zabbix server or API outage), the first successful poll carries every miss recorded during the gap, so a delegate that failed while monitoring was blind still alerts. The problem clears when that sample leaves the window. The `Delegate outcome is unavailable` trigger reports the gap itself after `{$ADM.DELEGATE.NODATA}`.

Check the trigger after import by feeding `missedblocks` values with `zabbix_sender` into a trapper copy of the master item. Expected results with the default macros:

| Counter samples (5-minute polls) | Expected |
|---|---|
| `40, 41` | No problem (one miss) |
| `40, 41, 42` | Problem opens (two misses) |
| `40, 41`, then `42` 30 minutes later | Problem opens (two misses 30 minutes apart, inside the 35-minute window) |
| `40, 41`, then `42` 45 minutes later | No problem (misses too far apart) |
| `100, 99, 100, 101` | No problem (rollback and restoration cancel; one new miss) |
| `100, 99, 100, 101, 102` | Problem opens (two new misses) |
| `40`, 45-minute polling gap, `42` | Problem opens, then clears about 35 minutes after the `42` sample |

`productivity` is collected for graphs but has no trigger: it is a lifetime ratio, so it reacts to an outage far later than `missedblocks`, and a long-running delegate can stay below a fixed threshold for months after the misses that caused it. Keeping this template on a separate logical host prevents linking a delegate identity to the forging node's host or IP in Zabbix inventory and events.

### Updating an existing installation

Older versions of this template had a `Delegate productivity is below the threshold` trigger and a `{$ADM.DELEGATE.PRODUCTIVITY.MIN}` macro. A re-import only removes them when **Delete missing** is enabled for **Triggers** (and for **Macros**, if you want to drop the unused macro). If it is disabled, the trigger stays on the template and its linked hosts and can still raise problems, even though the import succeeds.

To update safely:

1. In **Data collection → Templates → Import**, select the new `template_adamant_delegate_outcome.yaml` and enable **Create new**, **Update existing**, and **Delete missing** for **Triggers**. Leave **Delete missing** disabled for **Items**, so the `productivity` item and its history are kept.
2. Review the import preview. The only trigger that should be removed is `ADAMANT: Delegate productivity is below the threshold` (plus any trigger you added to this template by hand and do not want to lose; re-add it afterwards).
3. If you already imported without **Delete missing**, open the template's **Triggers** list and delete that trigger manually. Deleting a trigger does not delete its item or history.
4. Check **Monitoring → Problems** for open productivity problems on linked hosts. They are removed after the next housekeeper run.
