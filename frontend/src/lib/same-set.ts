export const sameSet = <T>(a: ReadonlySet<T>, b: ReadonlySet<T>) =>
	a.size === b.size && [...a].every((each) => b.has(each));
