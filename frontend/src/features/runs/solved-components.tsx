import { Link } from "@tanstack/react-router";
import { track } from "#/features/product-tips/track";
import type { VersionRef } from "#/features/versions/version-body";
import { VersionTypeRail } from "#/features/versions/version-type-rail";
import type { Run } from "#/sdk/generated/model/run";

export function TypeRail({
	run,
	solved,
	type,
}: {
	run: Run;
	solved: VersionRef;
	type: string | undefined;
}) {
	return (
		<VersionTypeRail
			version={solved}
			type={type}
			label="Solved components"
			summary="Read-only · outputs highlighted"
			onExport={(table, format) => {
				if (format === "csv") {
					track("results_downloaded", { table: table.toLowerCase() });
				}
			}}
			typeLink={(urlToken, props) => (
				<Link
					to="/runs/$id"
					params={{ id: run.id }}
					search={(previous) => ({ ...previous, type: urlToken })}
					{...props}
				/>
			)}
		/>
	);
}
