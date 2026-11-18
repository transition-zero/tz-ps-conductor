import type { Framework } from "@tz-ps-conductor/sdk/generated/model/framework";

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
