import { randomUUID } from "node:crypto";

const runId = randomUUID().slice(0, 8);
let counter = 0;

// One alias for a name within a scenario, unique across scenarios and runs, so a
// scenario can run twice against the same warehouse.
export function aliasesForScenario(): (name: string) => string {
	const aliases = new Map<string, string>();
	return (name) => {
		let alias = aliases.get(name);
		if (alias === undefined) {
			counter += 1;
			alias = `${name}-${runId}-${counter}`;
			aliases.set(name, alias);
		}
		return alias;
	};
}
