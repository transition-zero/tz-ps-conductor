import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import type { LocatedMessage } from "@tz-ps-conductor/sdk/generated/model/locatedMessage";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import { useId } from "react";
import { timestepLabel } from "@/features/networks/time-axis/timesteps";
import { Button } from "@/ui/button";
import { FileCheck2, X } from "@/ui/icons";
import { ScrollArea } from "@/ui/scroll-area";

function useSummaryLine() {
	const { t } = useLingui();
	return (network: Network) => {
		const counts = Object.values(network.component_counts ?? {});
		const total = counts.reduce((sum, count) => sum + count, 0);
		const held = counts.filter((count) => count > 0).length;
		const components = t`${plural(total, { one: "# component", other: "# components" })} in ${plural(held, { one: "# type", other: "# types" })}`;
		const timesteps = network.timesteps ?? [];
		const first = timesteps[0];
		const last = timesteps[timesteps.length - 1];
		if (first === undefined || last === undefined)
			return t`${components} · no time axis`;
		const snapshots = timesteps.length;
		const axis = t`${plural(snapshots, { one: "# snapshot", other: "# snapshots" })}`;
		const from = timestepLabel(first);
		const to = timestepLabel(last);
		return from === to
			? t`${components} · ${axis}, ${from}`
			: t`${components} · ${axis}, ${from} to ${to}`;
	};
}

// An attribute with no name keeps the empty name part, so `Carrier..co2` does not read
// as a component called `co2`.
function located({ component_type, name, attribute }: LocatedMessage) {
	const parts =
		attribute === null
			? [component_type, name]
			: [component_type ?? "", name ?? "", attribute];
	return parts.filter((part) => part !== null).join(".");
}

// Two warnings can read the same.
function keyed(warnings: readonly LocatedMessage[]) {
	const seen = new Map<string, number>();
	return warnings.map((warning) => {
		const text = `${located(warning)}: ${warning.message}`;
		const n = seen.get(text) ?? 0;
		seen.set(text, n + 1);
		return { key: `${text}#${n}`, warning };
	});
}

export function ImportedTile({ network }: { network: Network }) {
	const { t } = useLingui();
	const titleId = useId();
	const navigate = useNavigate();
	const summaryLine = useSummaryLine();
	const imported = useRouterState({
		select: (state) => state.location.state.imported,
	});
	if (
		imported?.network == null ||
		imported.project !== network.project ||
		imported.name !== network.name
	)
		return null;

	const { warnings, dropped_warnings: dropped } = imported;
	const fileName = imported.file_name;
	const dismiss = () =>
		void navigate({
			to: "/projects/$project/networks/$name",
			params: { project: network.project, name: network.name },
			replace: true,
			state: (previous) => ({ ...previous, imported: undefined }),
		});

	return (
		<div
			role="status"
			aria-labelledby={titleId}
			className="flex items-start gap-3 rounded-lg border bg-card px-4 py-3.5 text-sm"
		>
			<FileCheck2
				strokeWidth={1.75}
				className="mt-0.5 size-4.5 shrink-0 text-success"
			/>
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span id={titleId} className="font-semibold wrap-anywhere">
					{t`Imported ${fileName}`}
				</span>
				<span className="text-foreground-secondary tabular-nums">
					{summaryLine(imported.network)}
				</span>
				{warnings.length > 0 && (
					<ScrollArea className="mt-1.5 flex max-h-40 min-h-0 flex-col">
						<ul className="flex flex-col gap-0.5 text-warning">
							{keyed(warnings).map(({ key, warning }) => (
								<li key={key} className="wrap-anywhere whitespace-pre-wrap">
									{located(warning)}: {warning.message}
								</li>
							))}
						</ul>
					</ScrollArea>
				)}
				{dropped > 0 && (
					<span className="text-foreground-secondary">
						{t`${plural(dropped, {
							one: "# more warning was not kept; the server log holds it.",
							other:
								"# more warnings were not kept; the server log holds them all.",
						})}`}
					</span>
				)}
			</div>
			<Button
				variant="ghost"
				size="icon-sm"
				aria-label={t`Dismiss`}
				title={t`Dismiss`}
				onClick={dismiss}
				className="-my-1 -me-1.5 text-muted-foreground"
			>
				<X strokeWidth={1.75} className="size-3.5" />
			</Button>
		</div>
	);
}
