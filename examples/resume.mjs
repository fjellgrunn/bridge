// Operate only on disposable fixture files and a trusted journal.
import { readFileSync } from "node:fs";
import { SQLiteStore } from "../dist/sqlite.js";
import { advance, rollback } from "../dist/index.js";
if (!process.argv[2]) throw Error("Pass a disposable SQLite file");
const s = new SQLiteStore(process.argv[2], "demo/ledger");
try {
  const x = JSON.parse(readFileSync(0, "utf8"));
  if (x.rollback)
    console.log(
      JSON.stringify({
        restored: (await rollback(x.plan, s, x.progress)).items.length,
      }),
    );
  else
    console.log(
      JSON.stringify({
        plan: x.plan,
        progress: await advance(x.plan, s, x.progress ?? null, 2),
      }),
    );
} finally {
  s.close();
}
