import { AllCommunityModule, type Module } from "ag-grid-community";

export type GridEditionName = "community" | "enterprise";

export interface GridEdition {
	name: GridEditionName;
	modules: Module[];
}

// The fork seam. A licensed build replaces this file with one that sets the key,
// imports the enterprise modules lazily and answers "enterprise". Contract:
// resolve before the first grid mounts, and never reject.
export async function loadGridEdition(): Promise<GridEdition> {
	return { name: "community", modules: [AllCommunityModule] };
}
