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

export function isAutoColour(
	project: string,
	network: string,
	type: string,
	row: string,
	colour: string,
) {
	return picked.get(keyOf(project, network, type, row)) === normal(colour);
}

export function forgetAutoColour(
	project: string,
	network: string,
	type: string,
	row: string,
) {
	picked.delete(keyOf(project, network, type, row));
}
