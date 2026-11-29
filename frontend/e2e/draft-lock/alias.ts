const runId = Math.random().toString(36).slice(2, 6);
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
