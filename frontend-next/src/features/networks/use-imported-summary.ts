import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { ImportedCounts } from "@/features/networks/use-import-tray";

export function useImportedSummary() {
	const { t } = useLingui();
	return (counts: ImportedCounts | null) =>
		counts === null
			? undefined
			: [
					t`${plural(counts.buses, { one: "# bus", other: "# buses" })}`,
					t`${plural(counts.lines, { one: "# line", other: "# lines" })}`,
					t`${plural(counts.snapshots, { one: "# snapshot", other: "# snapshots" })}`,
				].join(" · ");
}
