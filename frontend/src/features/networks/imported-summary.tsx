import { CheckCircleIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import type { LocatedMessage } from "@tz-ps-conductor/sdk/generated/model/locatedMessage";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import { getListFrameworkComponentTypesQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useId, useRef } from "react";
import { typeMaps, typeNameOf } from "#/features/components/type-label";
import { formatCount, plural } from "#/lib/format-number";
import {
	Alert,
	AlertAction,
	AlertDescription,
	AlertTitle,
} from "#/ui/components/alert";
import { Button } from "#/ui/components/button";

// The slug the API gives a value the framework refused, which the import left out.
const VALUE_LEFT_OUT = "network-file-value-left-out";

// An attribute with no name keeps the empty name part, so `Carrier..co2` does not read as
// a component called `co2`.
function located({ component_type, name, attribute }: LocatedMessage): string {
	const parts =
		attribute === null
			? [component_type, name]
			: [component_type ?? "", name ?? "", attribute];
	return parts.filter((part) => part !== null).join(".");
}

function axisLine(timesteps: readonly string[]): string {
	return timesteps.length === 0
		? "No time axis"
		: `${plural(timesteps.length, "timestep")}, ${timesteps[0]} to ${timesteps[timesteps.length - 1]}`;
}

export function ImportedSummary({ network }: { network: Network }) {
	const titleId = useId();
	const warningsId = useId();
	const warningList = useRef<HTMLUListElement>(null);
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
	const leftOut = warnings.filter(
		(warning) => warning.type === VALUE_LEFT_OUT,
	).length;

	const lacksConstraints = (imported.network.constraints ?? []).length === 0;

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
				{lacksConstraints && <div>The file holds no custom constraints.</div>}
				{leftOut > 0 && (
					<div className="text-foreground">
						{imported.dropped_warnings > 0 && "At least "}
						{plural(leftOut, "value")}{" "}
						{leftOut === 1
							? "was left unset because it was not valid. Put it right in the grid."
							: "were left unset because they were not valid. Put them right in the grid."}{" "}
						<button
							type="button"
							className="text-link"
							onClick={() => {
								warningList.current?.scrollIntoView({ block: "nearest" });
								warningList.current?.focus();
							}}
						>
							See the warnings
						</button>
					</div>
				)}
				{warnings.length === 0 ? (
					<div>No warnings</div>
				) : (
					<div>
						<div id={warningsId}>{plural(warnings.length, "warning")}</div>
						<ul
							ref={warningList}
							tabIndex={-1}
							aria-labelledby={warningsId}
							className="list-disc ps-4"
						>
							{warnings.map((warning) => (
								<li key={`${located(warning)}-${warning.message}`}>
									{located(warning)}: {warning.message}
								</li>
							))}
						</ul>
						{imported.dropped_warnings > 0 && (
							<div>
								{plural(imported.dropped_warnings, "more warning")}{" "}
								{imported.dropped_warnings === 1 ? "was" : "were"} not kept; the
								server log holds{" "}
								{imported.dropped_warnings === 1 ? "it" : "them all"}.
							</div>
						)}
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
