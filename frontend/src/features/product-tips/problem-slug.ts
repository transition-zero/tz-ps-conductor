const PROBLEMS = "/problems/";
const SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** The slug of a problem `type` such as `/problems/network-exists`, or undefined when it holds none a usage event may carry. */
export function problemSlug(type: unknown): string | undefined {
	if (typeof type !== "string" || !type.startsWith(PROBLEMS)) return undefined;
	const slug = type.slice(PROBLEMS.length);
	return SLUG.test(slug) ? slug : undefined;
}
