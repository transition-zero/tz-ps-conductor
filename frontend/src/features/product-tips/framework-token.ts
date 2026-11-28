/** Conductor registers unsupported frameworks under any name, so only the two it
 * supports are sent by name. */
export function frameworkToken(name: string): "pypsa" | "calliope" | "other" {
	const lower = name.toLowerCase();
	return lower === "pypsa" || lower === "calliope" ? lower : "other";
}
