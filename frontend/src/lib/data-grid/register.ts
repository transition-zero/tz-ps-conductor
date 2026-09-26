import { ModuleRegistry } from "ag-grid-community";
import { type GridEditionName, loadGridEdition } from "./edition";

let edition: GridEditionName | undefined;

// A grid reads its modules once, when it is created, so this must settle before
// the first DataGrid renders.
export async function registerGridModules(): Promise<void> {
	const loaded = await loadGridEdition();
	ModuleRegistry.registerModules(loaded.modules);
	edition = loaded.name;
}

export function gridEdition(): GridEditionName {
	if (edition === undefined) {
		throw new Error(
			"registerGridModules() must settle before a DataGrid renders",
		);
	}
	return edition;
}
