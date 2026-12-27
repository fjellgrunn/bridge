# @fjell/bridge · TypeScript

Plans a copy between compatible stores, advances it in batches and verifies the destination. Persist a checkpoint to resume or roll back the copy.

[Source release 0.1.0](https://github.com/fjellgrunn/bridge/tree/d8b6d8161f5ac32e226963d7f018bf12caddc0c3) · [Tests](tests) · [Integration checks](docs/playbooks.md)

## Resume a transfer

Copy a bounded batch, save the checkpoint and retry from that point. Compare complete keys and values at the destination. Only undo writes that still match what the transfer wrote. Check application query results separately from record equality.

**Public API** · `plan`, `advance`, `verify`, `rollback`, `pack`, `unpack`

## Install in an application

Use Node.js 22.14+ or 24 with npm. Install this source archive in your application and commit the lockfile.

```sh
npm install --save-exact @fjell/bridge@https://codeload.github.com/fjellgrunn/bridge/tar.gz/d8b6d8161f5ac32e226963d7f018bf12caddc0c3
```

[API reference](https://getfjell.com/item-bridge.html?language=typescript) · [Diagram](https://getfjell.com/diagrams.html?language=typescript#flow-item-bridge) · [Dependencies](https://getfjell.com/architecture.html?language=typescript#part-bridge)

**Source release 0.1.0** · [Specification](https://github.com/fjellgrunn/specification) · [Conformance](https://github.com/fjellgrunn/conformance) · [Playbook](docs/playbooks.md) · [Agent guide](AGENTS.md) · [Rust](https://github.com/fjellgrunn/rust-bridge) · [Python](https://github.com/fjellgrunn/python-bridge)

## Run locally

Node 22.14+ or 24 with npm. Git is required for pinned source dependencies. Run at the repository root.

```sh
npm ci && npm test && npm run example && npm pack --dry-run
```

```ts
import {plan, advance, verify} from "@fjell/bridge";
import {SQLiteStore} from "@fjell/bridge/sqlite";
const store = new SQLiteStore(":memory:", "demo/ledger");
try {
  const transfer = plan(d, source, store.read());
  let state = null;
  do { state = await advance(transfer, store, state, 2); } while (!state.complete);
  console.log(verify(transfer, store.read()));
} finally { store.close(); }
```

The optional Node subpath uses `node:sqlite`, experimental in some Node 22
versions. The main module has no Node-only imports. [Run the example](examples/demo.mjs).

## Verify stored data and query results

1. Read a single consistent, authorized source snapshot. Validate `domain` and
   the full owner and reference graph. `pack` nests Items by immediate owner.
   `unpack` rejects a misplaced child even when its original key is intact.
2. Call `plan` with the target's read-only head. Review `create`, `keep`,
   `conflicts` and `atomicFrom`. Identity lists use full, typed key tokens.
   Equal records are retained. Any conflict blocks the entire operation.
3. Persist the original plan securely. `advance` adds at most the given number of
   Items in dependency order, checks the target revision and reads back the
   exact result. Persist each progress object beside its plan. A cycle and
   anything blocked behind it form one final group. `ATOMIC` means the group
   does not fit in this batch. All committed prefixes are closed snapshots.
4. `verify` compares complete source records and pre-existing unrelated target
   records. Check independent [application contracts](https://github.com/fjellgrunn/contracts)
   before switching consumers. Never delete a source as a side effect.
5. `rollback` restores the base under the same conditional write rule. An
   intervening writer, even one that wrote the same values, invalidates the
   receipt. Rollback needs a receipt, even for a plan with no creates.
   Restoring changed data also advances the target revision. A verified
   no-op leaves the revision alone. Integral JSON counts such as `1.0`
   are accepted on resume. Strings, booleans and fractions are rejected.

## Adapter contract and limits

Use an isolated namespace for each authority, tenant, domain and version.
`read` returns `{scope, revision, items}` from a single snapshot.
`commit(scope, revision, items)` must check the bound scope and generation and
replace exactly that namespace in one atomic operation. It returns a fresh,
never reused generation or absence on a mismatch. Other failures propagate.
Every writer must use the same protocol. Echoing a generation after an
unconditional write does not provide this guarantee.

This preview materializes the complete bounded dataset, including the base,
in memory. Each checkpoint replaces the namespace as a transaction. Use
dedicated staging stores. Large online migrations, change streams, arbitrary
database table layouts and cross-store atomicity are outside this profile.
Private plans contain full records. Receipts and plans must come from a
trusted journal. Treat missing acknowledgments and readback errors as
indeterminate. Inspect the durable target and replan, preserving any records
already present. A fresh plan cannot claim ownership of an earlier write.

## Interoperate

All three languages use the same version 1 wire plan, receipt, nested document
and SQLite staging tables. A header stores the current revision. Each row
stores its complete identity, ordinal and original JSON. Positions provide
stable iteration, while keys determine equality. See the [three-process
relay](https://github.com/fjellgrunn/conformance/blob/main/relay.py).
The resume programs take a trusted local journal on stdin and a disposable
SQLite path. They never contact a production service.

The synthetic Cup and Ledger records are adapted from [example-team](https://github.com/fjellgrunn/example-team/tree/785acd728d555d5a5e91841f5bb22b3ba64e72cc/fixtures) under Apache-2.0.
