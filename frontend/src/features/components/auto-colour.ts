interface AutoColour {
	colour: string;
}

const picked = new Map<string, AutoColour>();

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
	picked.set(keyOf(project, network, type, row), { colour: normal(colour) });
}

export function isAutoColour(
	project: string,
	network: string,
	type: string,
	row: string,
	colour: string,
) {
	return (
		picked.get(keyOf(project, network, type, row))?.colour === normal(colour)
	);
}

export const autoColourEntry = (
	project: string,
	network: string,
	type: string,
	row: string,
) => picked.get(keyOf(project, network, type, row));

export function forgetAutoColour(
	project: string,
	network: string,
	type: string,
	row: string,
	entry?: AutoColour,
) {
	const key = keyOf(project, network, type, row);
	if (entry === undefined || picked.get(key) === entry) picked.delete(key);
}
