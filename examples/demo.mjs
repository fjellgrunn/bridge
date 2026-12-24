import { readFileSync } from "node:fs";
import { domain } from "@fjell/schema";
import {
  pack,
  unpack,
  plan,
  advance,
  verify,
  rollback,
} from "../dist/index.js";
import { SQLiteStore } from "../dist/sqlite.js";
const load = (n) =>
  JSON.parse(
    readFileSync(new URL("../fixtures/" + n + ".json", import.meta.url)),
  );
const d = domain(load("ledger")),
  doc = pack(d, load("ledger-items"));
const target = new SQLiteStore(process.argv[2] ?? ":memory:", "demo/ledger");
try {
  const transfer = plan(d, unpack(d, doc), target.read());
  let state = null;
  do {
    state = await advance(transfer, target, state, 2);
  } while (!state.complete);
  console.log(
    JSON.stringify({
      created: state.count,
      verification: verify(transfer, target.read()),
    }),
  );
  if (!process.argv[2]) await rollback(transfer, target, state);
} finally {
  target.close();
}
