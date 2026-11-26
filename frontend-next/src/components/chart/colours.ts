const PALETTE_SIZE = 12;

/** The colour of each legend entry in order; with `hasOther`, the last is "Other". */
export function entryColours(count: number, hasOther = false): string[] {
	if (count === 1 && !hasOther) return ["var(--brand)"];
	return Array.from({ length: count }, (_, index) =>
		hasOther && index === count - 1
			? "var(--foreground-faint)"
			: `var(--chart-${(index % PALETTE_SIZE) + 1})`,
	);
}
