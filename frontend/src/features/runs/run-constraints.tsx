import { useQuery } from "@tanstack/react-query";
import type { VersionRef } from "#/features/versions/version-body";
import { formatNumber } from "#/lib/format-number";
import type { CellValues, ConstraintResult } from "#/sdk/generated/model";
import { getGetNetworkResultsQueryOptions } from "#/sdk/generated/networks/networks";
import { Badge } from "#/ui/components/badge";
import { PageSection } from "#/ui/components/page-header";

export function RunConstraints({ solved }: { solved: VersionRef }) {
	const results = useQuery(
		getGetNetworkResultsQueryOptions(solved.project, solved.network, {
			version: solved.version,
			series: false,
		}),
	);
	const constraints = results.data?.constraints ?? [];
	if (constraints.length === 0) {
		return null;
	}
	return (
		<PageSection title="Constraints">
			<div className="overflow-hidden rounded-xl bg-card ring-1 ring-foreground/10">
				<table aria-label="Constraints" className="w-full text-sm">
					<thead className="text-muted-foreground text-xs uppercase tracking-wide">
						<tr>
							<th scope="col" className="px-3 py-2 text-start font-normal">
								Name
							</th>
							<th scope="col" className="px-3 py-2 text-end font-normal">
								Dual
							</th>
							<th scope="col" className="px-3 py-2 text-start font-normal">
								<span className="sr-only">Binding</span>
							</th>
						</tr>
					</thead>
					<tbody>
						{constraints.map(({ name, dual, binding }) => (
							<tr key={name} className="border-t">
								<td className="px-3 py-1.5 font-mono">{name}</td>
								<td className="px-3 py-1.5 text-end tabular-nums">
									{typeof dual === "number" ? formatNumber(dual) : "—"}
								</td>
								<td className="px-3 py-1.5">
									<BindingBadge binding={binding} />
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</PageSection>
	);
}

function BindingBadge({ binding }: Pick<ConstraintResult, "binding">) {
	if (typeof binding === "boolean") {
		return binding && <Badge variant="secondary">Binding</Badge>;
	}
	const binds = sumTotals(binding);
	if (binds === 0) {
		return null;
	}
	return (
		<Badge variant="secondary">
			Binding in {formatNumber(binds)} of {formatNumber(countCells(binding))}
		</Badge>
	);
}

function sumTotals({ rows }: CellValues) {
	return rows.reduce((sum, row) => sum + row.total, 0);
}

function countCells({ rows }: CellValues) {
	return rows.reduce(
		(sum, row) =>
			sum + (row.values?.filter((value) => value !== null).length ?? 1),
		0,
	);
}
