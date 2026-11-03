function listed(names: readonly string[]): string {
	if (names.length < 2) {
		return names.join("");
	}
	return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

export function StillComputing({ measures }: { measures: readonly string[] }) {
	if (measures.length === 0) {
		return null;
	}
	return (
		<p className="text-muted-foreground text-sm">
			{listed(measures)} {measures.length === 1 ? "is" : "are"} still being
			computed.
		</p>
	);
}
