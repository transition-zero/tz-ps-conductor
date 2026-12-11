// Keyed by the create's id, which a rename and an Undo keep and no other row takes, so
// a row that reuses a name never inherits its memory. Each name the row held keeps the
// colour picked for it, since a rename's write re-runs from the old name and an Undo
// brings the old name and colour back.
const picked = new Map<string, Map<string, string>>();

const normal = (colour: string) => colour.trim().toLowerCase();

export function recordAutoColour(id: string, name: string, colour: string) {
	const names = picked.get(id) ?? new Map<string, string>();
	names.set(name, normal(colour));
	picked.set(id, names);
}

export const isAutoColour = (id: string, name: string, colour: string) =>
	picked.get(id)?.get(name) === normal(colour);
