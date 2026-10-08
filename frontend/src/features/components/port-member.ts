// A family's name comes from the framework and may hold any character, so it is
// compared as a literal prefix, never built into a pattern.
export function portMemberNumber(
	familyName: string,
	key: string,
): number | undefined {
	if (!key.startsWith(familyName)) {
		return undefined;
	}
	const suffix = key.slice(familyName.length);
	return /^([2-9]|[1-9]\d+)$/.test(suffix) ? Number(suffix) : undefined;
}
