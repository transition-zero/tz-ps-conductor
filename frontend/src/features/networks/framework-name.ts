import type { Framework } from "#/sdk/generated/model/framework";

export function frameworkName(
	frameworks: readonly Framework[] | undefined,
	stored: string,
): string {
	const wanted = stored.toLowerCase();
	return (
		frameworks?.find(({ name }) => name.toLowerCase() === wanted)?.name ??
		stored
	);
}
