/** Conditional, bounded-snapshot transfers. Only a scoped store performs I/O. */
import { type Domain, type Snapshot } from "@fjell/schema";
export interface Head {
    scope: string;
    revision: string;
    items: Snapshot[];
}
export interface Store {
    read(): Head | Promise<Head>;
    /** Atomically replace exactly one namespace if BOTH scope and revision still match.
     * Return the fresh, never reused revision, or null when the precondition failed. */
    commit(scope: string, revision: string, items: Snapshot[]): string | null | Promise<string | null>;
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
export declare class BridgeError extends Error {
    readonly code: "HEAD" | "PLAN" | "CONFLICT" | "STALE" | "ATOMIC" | "PROGRESS" | "READBACK" | "DOCUMENT";
    constructor(code: "HEAD" | "PLAN" | "CONFLICT" | "STALE" | "ATOMIC" | "PROGRESS" | "READBACK" | "DOCUMENT");
}
/** No writes. Ascending dependency order; unresolved cycles are one final atomic group. */
export declare function plan(d: Domain, raw: unknown, target: Head): Plan;
/** Advance one batch. Persist the plan and returned progress in a trusted journal. */
export declare function advance(input: Plan, store: Store, prior?: Progress | null, limit?: number): Promise<Progress>;
/** Restore the base only if the entire namespace remains at the exact owned revision. */
export declare function rollback(input: Plan, store: Store, prior: Progress): Promise<Head>;
/** Compare both source rows and previously unrelated target records. */
export declare function verify(input: Plan, target: Head): {
    ok: boolean;
    changed: number;
    missing: number;
    extra: number;
};
/** In-memory fixture store. Give each store instance its own stable scope. */
export declare class MemoryStore implements Store {
    #private;
    constructor(scope: string, items?: Snapshot[]);
    read(): Head;
    commit(scope: string, revision: string, items: Snapshot[]): string | null;
}
type Node = {
    item: Snapshot;
    children: Node[];
};
export declare function pack(d: Domain, raw: unknown): {
    format: "fjell.documents/1";
    domain: string;
    version: number;
    roots: Node[];
};
export declare function unpack(d: Domain, raw: unknown): Snapshot[];
export {};
