import { useQuery } from "@tanstack/react-query";
import type { VersionRef } from "#/features/versions/version-body";
import { formatNumber } from "#/lib/format-number";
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
									{dual === null ? "—" : formatNumber(dual)}
								</td>
								<td className="px-3 py-1.5">
									{binding && <Badge variant="secondary">Binding</Badge>}
								</td>
							</tr>
						))}
					</tbody>
				</table>
			</div>
		</PageSection>
	);
}
