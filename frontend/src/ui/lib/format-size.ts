const SIZE_UNITS = ["B", "kB", "MB", "GB", "TB"];

// Decimal units, as a file manager shows them.
export function formatSize(bytes: number): string {
	let value = bytes;
	let unit = 0;
	while (value >= 1000 && unit < SIZE_UNITS.length - 1) {
		value /= 1000;
		unit += 1;
	}
	const shown = value.toLocaleString("en-GB", {
		maximumFractionDigits: unit === 0 ? 0 : 1,
	});
	return `${shown} ${SIZE_UNITS[unit]}`;
}
