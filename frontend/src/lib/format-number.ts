const COUNT = new Intl.NumberFormat("en-GB");
const NUMBER = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 6 });

export function formatCount(count: number): string {
	return COUNT.format(count);
}

// A solver's -0, or a tiny negative rounded away, would otherwise read "-0".
export function formatNumber(value: number): string {
	const shown = NUMBER.format(value);
	return shown === "-0" ? "0" : shown;
}

export function plural(count: number, one: string, many = `${one}s`): string {
	return `${formatCount(count)} ${count === 1 ? one : many}`;
}
