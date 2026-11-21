// For a key a user names, such as a component: `record[key]` reads the prototype's
// `constructor` or `__proto__` where the record holds none of its own.
export function own<T>(
	record: Readonly<Record<string, T>> | undefined,
	key: string,
): T | undefined {
	return record !== undefined && Object.hasOwn(record, key)
		? record[key]
		: undefined;
}
