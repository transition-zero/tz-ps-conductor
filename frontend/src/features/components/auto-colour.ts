const picked = new Map<string, string>();

const keyOf = (project: string, network: string, type: string, row: string) =>
	JSON.stringify([project, network, type, row]);

const normal = (colour: string) => colour.trim().toLowerCase();

export function recordAutoColour(
	project: string,
	network: string,
	type: string,
	row: string,
	colour: string,
) {
	picked.set(keyOf(project, network, type, row), normal(colour));
}

/** Whether `colour` is still the one the grid's Add picked for `row`. */
export function isAutoColour(
	project: string,
	network: string,
	type: string,
	row: string,
	colour: string,
) {
	return picked.get(keyOf(project, network, type, row)) === normal(colour);
}
