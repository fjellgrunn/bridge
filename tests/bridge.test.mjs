import { test } from "node:test";
import { strict as a } from "node:assert";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { domain, snapshot } from "@fjell/schema";
import {
  MemoryStore,
  plan,
  verify,
  advance,
  rollback,
  pack,
  unpack,
} from "../dist/index.js";
import { SQLiteStore } from "../dist/sqlite.js";
const load = (n) =>
  JSON.parse(
    readFileSync(new URL("../fixtures/" + n + ".json", import.meta.url)),
  );
const d = domain(load("ledger")),
  rows = load("ledger-items");
for (const name of ["cup", "ledger"])
  test(
    name + " nested document lossless round trip and invalid owner rejection",
    () => {
      const def = domain(load(name)),
        r = load(name + "-items"),
        doc = pack(def, r.toReversed());
      const copy = unpack(def, JSON.parse(JSON.stringify(doc)));
      a.ok(
        verify(
          plan(def, r, new MemoryStore("a").read()),
          new MemoryStore("a", copy).read(),
        ).ok,
      );
      const branch = doc.roots.find((x) => x.children.length);
      doc.roots.push(branch.children.pop());
      a.throws(() => unpack(def, doc), { code: "DOCUMENT" });
    },
  );
for (const kind of ["memory", "sqlite"])
  test(
    kind + " checkpoint, fresh read, harmless replay and exact rollback",
    async () => {
      const s =
        kind === "memory"
          ? new MemoryStore("A")
          : new SQLiteStore(":memory:", "A");
      try {
        const seed = [
          rows[0],
          { ...rows[4], key: { kt: "merchant", pk: "other" } },
        ];
        s.commit("A", s.read().revision, seed);
        const p = plan(d, rows, s.read());
        a.equal(p.create.length, 4);
        a.equal(p.keep.length, 1);
        a.equal(verify(p, s.read()).missing, 4);
        let receipt = null;
        for (let i = 1; i <= 4; i++) {
          receipt = JSON.parse(
            JSON.stringify(
              await advance(JSON.parse(JSON.stringify(p)), s, receipt, 1),
            ),
          );
          a.equal(receipt.count, i);
          a.equal(receipt.complete, i === 4);
          snapshot(d, s.read().items);
        }
        a.ok(verify(p, s.read()).ok);
        a.deepEqual(await advance(p, s, receipt), receipt);
        a.equal(plan(d, rows, s.read()).create.length, 0);
        await a.rejects(advance(p, s), { code: "STALE" });
        a.deepEqual((await rollback(p, s, receipt)).items, seed);
        await a.rejects(rollback(p, s, receipt), { code: "STALE" });
      } finally {
        s.close?.();
      }
    },
  );
test("stale, mismatched scope, corrupt plan, wrong progress and changed target stop", async () => {
  const s = new MemoryStore("A"),
    p = plan(d, rows, s.read());
  await a.rejects(advance(p, new MemoryStore("B")), { code: "STALE" });
  await a.rejects(advance({ ...p, create: [] }, s), { code: "PLAN" });
  await a.rejects(advance(p, s, null, 0), { code: "PROGRESS" });
  const receipt = await advance(p, s, null, 1);
  await a.rejects(advance(p, s, { ...receipt, scope: "B" }), {
    code: "PROGRESS",
  });
  s.commit("A", s.read().revision, s.read().items);
  await a.rejects(advance(p, s, receipt), { code: "STALE" });
  await a.rejects(rollback(p, s, receipt), { code: "STALE" });
  const conflict = new MemoryStore("A", [{ ...rows[0], label: "else" }]);
  const bad = plan(d, rows, conflict.read());
  a.equal(bad.conflicts.length, 1);
  a.equal(verify(bad, conflict.read()).changed, 1);
  await a.rejects(advance(bad, conflict), { code: "CONFLICT" });
  a.equal(conflict.read().items.length, 1);
});
test("concurrent attempts have one winner; failed readback cannot be acknowledged", async () => {
  const s = new MemoryStore("A"),
    p = plan(d, rows, s.read());
  const results = await Promise.allSettled([advance(p, s), advance(p, s)]);
  a.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  a.equal(results.find((r) => r.status === "rejected").reason.code, "STALE");
  const liar = new MemoryStore("A");
  liar.commit = () => "v1";
  await a.rejects(advance(p, liar), { code: "READBACK" });
});
test("SQLite persists full typed keys across reopen and protects other tenants", async () => {
  const folder = mkdtempSync(join(tmpdir(), "fjell-")),
    path = join(folder, "stage.db");
  const a1 = new SQLiteStore(path, "first"),
    a2 = new SQLiteStore(path, "first"),
    b = new SQLiteStore(path, "second");
  try {
    const p = plan(d, rows, a1.read());
    const r = await advance(p, a1, null, 2);
    a1.close();
    a.equal(a2.commit("first", p.base.revision, []), null);
    a.equal(a2.commit("second", r.revision, []), null);
    const open = new SQLiteStore(path, "first");
    try {
      const next = await advance(p, open, r);
      a.ok(next.complete);
      a.ok(verify(p, a2.read()).ok);
      a.equal(b.read().items.length, 0);
      const prior = a2.read();
      a.throws(() => a2.commit("first", prior.revision, [rows[0], rows[0]]));
      a.deepEqual(a2.read(), prior);
    } finally {
      open.close();
    }
  } finally {
    a2.close();
    b.close();
    rmSync(folder, { recursive: true });
  }
});
test("cyclic references never produce a broken checkpoint", async () => {
  const raw = load("ledger");
  raw.items.account.refs = { other: "account" };
  const def = domain(raw);
  const pair = ["a", "b"].map((pk, i) => ({
    ...rows[0],
    key: { kt: "account", pk },
    refs: { other: { key: { kt: "account", pk: i ? "a" : "b" } } },
  }));
  const s = new MemoryStore("X"),
    p = plan(def, pair, s.read());
  a.equal(p.atomicFrom, 0);
  await a.rejects(advance(p, s, null, 1), { code: "ATOMIC" });
  a.equal(s.read().items.length, 0);
  a.ok((await advance(p, s, null, 2)).complete);
});

test("rollback requires the receipt even with an untouched target", async () => {
  const s = new MemoryStore("a");
  const p = plan(d, rows, s.read());
  await a.rejects(rollback(p, s, null), /PROGRESS/);
  a.deepEqual(s.read(), p.base);
});
test("two writers cannot both advance the same receipt", async () => {
  const s = new MemoryStore("a");
  const p = plan(d, rows, s.read());
  const receipt = await advance(p, s, null, 1);
  const run = () => advance(p, s, receipt, 1);
  const results = await Promise.allSettled([run(), run()]);
  a.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  a.equal(
    results.filter((r) => r.status === "rejected" && r.reason.code === "STALE")
      .length,
    1,
  );
  a.equal(s.read().items.length, 2);
  const winner = results.find((r) => r.status === "fulfilled").value;
  const end = await advance(p, s, winner, rows.length);
  a.ok(verify(p, s.read()).ok);
  a.equal(end.complete, true);
});
