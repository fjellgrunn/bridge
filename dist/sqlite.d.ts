import { type Snapshot } from "@fjell/schema";
import { type Store, type Head } from "./index.js";
export declare class SQLiteStore implements Store {
    #private;
    readonly scope: string;
    constructor(filename: string, scope: string);
    close(): void;
    read(): Head;
    commit(scope: string, revision: string, items: Snapshot[]): string | null;
}
