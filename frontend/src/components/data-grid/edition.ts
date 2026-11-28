import type { Module } from "ag-grid-community";
import { gridModules } from "@/components/data-grid/modules";

export type GridEditionName = "community" | "enterprise";

export interface GridEdition {
	name: GridEditionName;
	modules: Module[];
}

// The fork seam. A licensed build replaces this file with one that sets the key,
// imports the enterprise modules lazily, spreads `gridModules` beside them and answers
// "enterprise". Contract: never reject, and resolve before the first grid mounts, since
// a grid reads its modules once, when it is created.
export async function loadGridEdition(): Promise<GridEdition> {
	return { name: "community", modules: [...gridModules] };
}
