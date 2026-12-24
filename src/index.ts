/** Conditional, bounded-snapshot transfers. Only a scoped store performs I/O. */
import {
  domain,
  identity,
  parent,
  snapshot,
  type Domain,
  type Snapshot,
} from "@fjell/schema";
export interface Head {
  scope: string;
  revision: string;
  items: Snapshot[];
}
export interface Store {
  read(): Head | Promise<Head>;
  /** Atomically replace exactly one namespace if BOTH scope and revision still match.
   * Return the fresh, never reused revision, or null when the precondition failed. */
  commit(
    scope: string,
    revision: string,
    items: Snapshot[],
  ): string | null | Promise<string | null>;
}
export interface Plan {
  format: "fjell.transfer/1";
  domain: Domain;
  source: Snapshot[];
  base: Head;
  create: string[];
  keep: string[];
  conflicts: string[];
  atomicFrom: number;
}
export interface Progress {
  format: "fjell.progress/1";
  scope: string;
  baseRevision: string;
  revision: string;
  count: number;
  complete: boolean;
}
export class BridgeError extends Error {
  constructor(
    readonly code:
      | "HEAD"
      | "PLAN"
      | "CONFLICT"
      | "STALE"
      | "ATOMIC"
      | "PROGRESS"
      | "READBACK"
      | "DOCUMENT",
  ) {
    super(code);
    this.name = "BridgeError";
  }
}
function check(ok: unknown, code: BridgeError["code"]): asserts ok {
  if (!ok) throw new BridgeError(code);
}
function canonical(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(canonical);
  if (x !== null && typeof x === "object")
    return Object.fromEntries(
      Object.keys(x)
        .sort()
        .map((k) => [k, canonical((x as Record<string, unknown>)[k])]),
    );
  return x;
}
const same = (a: unknown, b: unknown) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const token = (s: unknown): s is string =>
  typeof s === "string" &&
  s.length > 0 &&
  s.length <= 256 &&
  !/[\u0000\ud800-\udfff]/u.test(s) &&
  [...s].length <= 128;
const indexed = (rows: Snapshot[]) =>
  new Map(rows.map((r) => [identity(r.key), r]));
function equalItems(a: Snapshot[], b: Snapshot[]) {
  const ix = indexed(b);
  return (
    a.length === b.length && a.every((r) => same(r, ix.get(identity(r.key))))
  );
}
function validateHead(d: Domain, h: Head): Head {
  check(
    h && Object.keys(h).length === 3 && token(h.scope) && token(h.revision),
    "HEAD",
  );
  return { scope: h.scope, revision: h.revision, items: snapshot(d, h.items) };
}
function requirements(row: Snapshot) {
  const owner = parent(row.key);
  return new Set([
    ...(owner ? [identity(owner)] : []),
    ...Object.values(row.refs ?? {}).map((r) => identity(r.key)),
  ]);
}
/** No writes. Ascending dependency order; unresolved cycles are one final atomic group. */
export function plan(d: Domain, raw: unknown, target: Head): Plan {
  const schema = domain(d),
    source = snapshot(schema, raw),
    base = validateHead(schema, target),
    existing = indexed(base.items);
  const keep: string[] = [],
    conflicts: string[] = [],
    create: string[] = [],
    pending = new Map<string, number>(),
    children = new Map<string, string[]>();
  for (const row of source) {
    const id = identity(row.key),
      prior = existing.get(id);
    if (prior) {
      (same(prior, row) ? keep : conflicts).push(id);
      continue;
    }
    const deps = [...requirements(row)].filter((k) => !existing.has(k));
    if (!deps.length) create.push(id);
    else pending.set(id, deps.length);
    for (const dep of deps) {
      const list = children.get(dep) ?? [];
      list.push(id);
      children.set(dep, list);
    }
  }
  for (let i = 0; i < create.length; i++) {
    for (const child of children.get(create[i]!) ?? []) {
      const count = pending.get(child)! - 1;
      if (count === 0) {
        pending.delete(child);
        create.push(child);
      } else pending.set(child, count);
    }
  }
  const atomicFrom = create.length;
  for (const id of pending.keys()) create.push(id);
  return {
    format: "fjell.transfer/1",
    domain: schema,
    source,
    base,
    create,
    keep,
    conflicts,
    atomicFrom,
  };
}
function validated(p: Plan) {
  check(p?.format === "fjell.transfer/1", "PLAN");
  const copy = plan(p.domain, p.source, p.base);
  check(same(p, copy), "PLAN");
  return copy;
}
function expected(p: Plan, count: number) {
  const ix = indexed(p.source);
  return [...p.base.items, ...p.create.slice(0, count).map((t) => ix.get(t)!)];
}
function progress(p: Plan, revision: string, count: number): Progress {
  return {
    format: "fjell.progress/1",
    scope: p.base.scope,
    baseRevision: p.base.revision,
    revision,
    count,
    complete: count === p.create.length,
  };
}
async function resume(p: Plan, store: Store, prior: Progress | null) {
  check(!p.conflicts.length, "CONFLICT");
  const state =
    prior === null ? progress(p, p.base.revision, 0) : structuredClone(prior);
  check(
    state &&
      Number.isSafeInteger(state.count) &&
      state.count >= 0 &&
      (state.count <= p.atomicFrom || state.count === p.create.length) &&
      token(state.revision) &&
      same(state, progress(p, state.revision, state.count)) &&
      (state.count === 0
        ? state.revision === p.base.revision
        : state.revision !== p.base.revision),
    "PROGRESS",
  );
  const h = validateHead(p.domain, await store.read());
  check(
    h.scope === p.base.scope &&
      h.revision === state.revision &&
      equalItems(h.items, expected(p, state.count)),
    "STALE",
  );
  return state;
}
async function commit(p: Plan, store: Store, rev: string, items: Snapshot[]) {
  const next = await store.commit(p.base.scope, rev, snapshot(p.domain, items));
  check(next !== null, "STALE");
  check(token(next) && next !== rev && next !== p.base.revision, "READBACK");
  const h = validateHead(p.domain, await store.read());
  check(
    h.scope === p.base.scope &&
      h.revision === next &&
      equalItems(h.items, items),
    "READBACK",
  );
  return h;
}
/** Advance one batch. Persist the plan and returned progress in a trusted journal. */
export async function advance(
  input: Plan,
  store: Store,
  prior: Progress | null = null,
  limit = 100,
): Promise<Progress> {
  const p = validated(input);
  check(Number.isSafeInteger(limit) && limit > 0, "PROGRESS");
  const state = await resume(p, store, prior);
  if (state.complete) return state;
  let n = Math.min(state.count + limit, p.create.length);
  if (n > p.atomicFrom && n < p.create.length) n = p.atomicFrom;
  check(n > state.count, "ATOMIC");
  const h = await commit(p, store, state.revision, expected(p, n));
  return progress(p, h.revision, n);
}
/** Restore the base only if the entire namespace remains at the exact owned revision. */
export async function rollback(
  input: Plan,
  store: Store,
  prior: Progress,
): Promise<Head> {
  const p = validated(input);
  check(prior != null, "PROGRESS");
  const state = await resume(p, store, prior);
  return state.count === 0
    ? structuredClone(p.base)
    : commit(p, store, state.revision, p.base.items);
}
/** Compare both source rows and previously unrelated target records. */
export function verify(input: Plan, target: Head) {
  const p = validated(input),
    actual = validateHead(p.domain, target);
  check(actual.scope === p.base.scope, "STALE");
  const want = indexed([...p.base.items, ...p.source]),
    got = indexed(actual.items);
  let changed = 0,
    missing = 0;
  for (const [id, row] of want) {
    if (!got.has(id)) missing++;
    else if (!same(row, got.get(id))) changed++;
  }
  const extra = got.size - want.size + missing;
  return {
    ok: !(changed || missing || extra || p.conflicts.length),
    changed,
    missing,
    extra,
  };
}
/** In-memory fixture store. Give each store instance its own stable scope. */
export class MemoryStore implements Store {
  #head: Head;
  #seq = 0;
  constructor(scope: string, items: Snapshot[] = []) {
    this.#head = { scope, revision: "m0", items: structuredClone(items) };
  }
  read() {
    return structuredClone(this.#head);
  }
  commit(scope: string, revision: string, items: Snapshot[]) {
    if (this.#head.scope !== scope || this.#head.revision !== revision)
      return null;
    this.#head = {
      scope,
      revision: "m" + ++this.#seq,
      items: structuredClone(items),
    };
    return this.#head.revision;
  }
}
type Node = { item: Snapshot; children: Node[] };
export function pack(d: Domain, raw: unknown) {
  const rows = snapshot(d, raw);
  const nodes = new Map<string, Node>(
    rows.map((item) => [identity(item.key), { item, children: [] }]),
  );
  const roots: Node[] = [];
  for (const node of nodes.values()) {
    const p = parent(node.item.key);
    if (!p) roots.push(node);
    else nodes.get(identity(p))!.children.push(node);
  }
  return {
    format: "fjell.documents/1" as const,
    domain: d.name,
    version: d.version,
    roots,
  };
}
function shape(raw: unknown, keys: string[]): raw is Record<string, unknown> {
  return (
    raw !== null &&
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    Object.keys(raw).length === keys.length &&
    keys.every((k) => Object.hasOwn(raw, k))
  );
}
export function unpack(d: Domain, raw: unknown) {
  check(
    shape(raw, ["format", "domain", "version", "roots"]) &&
      raw.format === "fjell.documents/1" &&
      raw.domain === d.name &&
      raw.version === d.version,
    "DOCUMENT",
  );
  const rows: unknown[] = [];
  function walk(nodes: unknown, owner: string | null, depth: number) {
    check(Array.isArray(nodes) && (depth <= 5 || !nodes.length), "DOCUMENT");
    for (const node of nodes) {
      check(shape(node, ["item", "children"]), "DOCUMENT");
      const row = snapshotOne(d, node.item);
      const p = parent(row.key);
      check((p ? identity(p) : null) === owner, "DOCUMENT");
      rows.push(row);
      walk(node.children, identity(row.key), depth + 1);
    }
  }
  walk(raw.roots, null, 0);
  return snapshot(d, rows);
}
import { item as snapshotOne } from "@fjell/schema";
