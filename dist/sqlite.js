/** SQLite staging catalog shared with the native Rust and Python implementations. */
import { DatabaseSync } from "node:sqlite";
import { identity } from "@fjell/schema";
import { BridgeError } from "./index.js";
export class SQLiteStore {
    scope;
    #db;
    constructor(filename, scope) {
        this.scope = scope;
        this.#db = new DatabaseSync(filename);
        try {
            this.#db.exec("PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS fjell_bridge_head(scope TEXT PRIMARY KEY,revision TEXT NOT NULL);CREATE TABLE IF NOT EXISTS fjell_bridge_row(scope TEXT NOT NULL,token TEXT NOT NULL,pos INTEGER NOT NULL,body TEXT NOT NULL,PRIMARY KEY(scope,token),UNIQUE(scope,pos));");
            this.#db
                .prepare("INSERT INTO fjell_bridge_head VALUES(?,lower(hex(randomblob(16)))) ON CONFLICT(scope) DO NOTHING")
                .run(scope);
        }
        catch (e) {
            this.#db.close();
            throw e;
        }
    }
    close() {
        this.#db.close();
    }
    read() {
        const rows = this.#db
            .prepare("SELECT h.revision,r.token,r.body FROM fjell_bridge_head h LEFT JOIN fjell_bridge_row r USING(scope) WHERE h.scope=? ORDER BY r.pos")
            .all(this.scope);
        if (typeof rows[0]?.revision !== "string")
            throw new BridgeError("HEAD");
        const items = rows.flatMap((r) => {
            if (r.body === null)
                return [];
            const row = JSON.parse(String(r.body));
            if (identity(row.key) !== r.token)
                throw new BridgeError("HEAD");
            return [row];
        });
        return { scope: this.scope, revision: rows[0].revision, items };
    }
    commit(scope, revision, items) {
        if (scope !== this.scope)
            return null;
        this.#db.exec("BEGIN IMMEDIATE");
        try {
            const result = this.#db
                .prepare("UPDATE fjell_bridge_head SET revision=lower(hex(randomblob(16))) WHERE scope=? AND revision=? RETURNING revision")
                .get(scope, revision);
            if (!result) {
                this.#db.exec("ROLLBACK");
                return null;
            }
            if (typeof result.revision !== "string")
                throw new BridgeError("HEAD");
            this.#db.prepare("DELETE FROM fjell_bridge_row WHERE scope=?").run(scope);
            const insert = this.#db.prepare("INSERT INTO fjell_bridge_row VALUES(?,?,?,?)");
            items.forEach((r, i) => insert.run(scope, identity(r.key), i, JSON.stringify(r)));
            this.#db.exec("COMMIT");
            return result.revision;
        }
        catch (e) {
            this.#db.exec("ROLLBACK");
            throw e;
        }
    }
}
