const COUNT = new Intl.NumberFormat("en-GB");

export function formatCount(count: number): string {
	return COUNT.format(count);
}

export function plural(count: number, one: string, many = `${one}s`): string {
	return `${formatCount(count)} ${count === 1 ? one : many}`;
}
