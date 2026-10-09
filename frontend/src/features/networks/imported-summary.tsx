import { CheckCircleIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useId } from "react";
import { typeMaps, typeNameOf } from "#/features/components/type-label";
import { formatCount, plural } from "#/lib/format-number";
import type { Network } from "#/sdk/generated/model/network";
import { getListFrameworkComponentTypesQueryOptions } from "#/sdk/generated/registry/registry";
import {
	Alert,
	AlertAction,
	AlertDescription,
	AlertTitle,
} from "#/ui/components/alert";
import { Button } from "#/ui/components/button";

function axisLine(timesteps: readonly string[]): string {
	return timesteps.length === 0
		? "No time axis"
		: `${plural(timesteps.length, "timestep")}, ${timesteps[0]} to ${timesteps[timesteps.length - 1]}`;
}

export function ImportedSummary({ network }: { network: Network }) {
	const titleId = useId();
	const navigate = useNavigate();
	const imported = useRouterState({
		select: (state) => state.location.state.imported,
	});
	const types = useQuery(
		getListFrameworkComponentTypesQueryOptions(network.framework),
	);
	if (
		imported?.network == null ||
		imported.project !== network.project ||
		imported.name !== network.name
	) {
		return null;
	}
	const { names } = typeMaps(types.data?.items ?? []);
	const counts = Object.entries(imported.network.component_counts ?? {})
		.filter(([, count]) => count > 0)
		.map(([token, count]) => ({ type: typeNameOf(names, token), count }))
		.sort((a, b) => a.type.localeCompare(b.type));
	const { warnings } = imported;

	const dismiss = () =>
		void navigate({
			to: "/projects/$project/networks/$name",
			params: { project: network.project, name: network.name },
			replace: true,
			state: (previous) => ({ ...previous, imported: undefined }),
		});

	return (
		<Alert role="status" aria-labelledby={titleId}>
			<CheckCircleIcon />
			<AlertTitle id={titleId}>Imported {imported.file_name}</AlertTitle>
			<AlertDescription className="flex flex-col gap-2 text-muted-foreground">
				<ul className="flex flex-wrap gap-x-4 gap-y-1">
					{counts.map(({ type, count }) => (
						<li key={type} className="flex gap-1.5">
							<span>{type}</span>
							<span className="text-foreground tabular-nums">
								{formatCount(count)}
							</span>
						</li>
					))}
				</ul>
				<div>{axisLine(imported.network.timesteps ?? [])}</div>
				{warnings.length === 0 ? (
					<div>No warnings</div>
				) : (
					<div>
						<div>{plural(warnings.length, "warning")}</div>
						<ul className="list-disc ps-4">
							{warnings.map((warning) => (
								<li key={`${warning.location}-${warning.message}`}>
									{warning.location}: {warning.message}
								</li>
							))}
						</ul>
					</div>
				)}
			</AlertDescription>
			<AlertAction>
				<Button variant="ghost" size="sm" onClick={dismiss}>
					Dismiss
				</Button>
			</AlertAction>
		</Alert>
	);
}
