import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { timestepLabel } from "@/features/networks/time-axis/timesteps";
import { Button } from "@/ui/button";
import { CircleAlertIcon } from "@/ui/icons";

export interface BadCell {
	index: number;
	text: string;
}

export function SeriesProblems({
	component,
	cells,
	labels,
	elsewhere,
	onGoTo,
}: {
	component: string;
	cells: readonly BadCell[];
	labels: readonly string[];
	// Cells that are not numbers in the draft's other series.
	elsewhere: number;
	onGoTo: (cell: BadCell) => void;
}) {
	const { t } = useLingui();
	const titleId = useId();
	const [first] = cells;
	const count = cells.length + elsewhere;
	if (count === 0) return null;
	const label =
		first === undefined ? "" : timestepLabel(labels[first.index] ?? "");
	const text = first?.text ?? "";
	return (
		<div
			role="status"
			aria-labelledby={titleId}
			className="flex shrink-0 items-start gap-2.5 rounded-lg border border-destructive/35 bg-destructive/5 px-3 py-2.5 text-sm"
		>
			<CircleAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
			<div className="flex min-w-0 flex-1 flex-col gap-0.5">
				<span id={titleId} className="font-semibold text-destructive">
					{plural(count, {
						one: "# cell is not a number",
						other: "# cells are not numbers",
					})}
				</span>
				<span className="text-foreground-secondary leading-snug">
					{first !== undefined && (
						<>
							{/* biome-ignore-start lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}
							<Trans>
								{component} at{" "}
								<span className="font-mono text-xs">{label}</span>: “{text}”.
							</Trans>
							{/* biome-ignore-end lint/style/noJsxLiterals: the message holds markup, so it is a Trans */}{" "}
						</>
					)}
					{elsewhere > 0 &&
						`${plural(elsewhere, {
							one: "# cell in other series of the draft.",
							other: "# cells in other series of the draft.",
						})} `}
					{plural(count, {
						one: "Save stays off until it is fixed.",
						other: "Save stays off until they are fixed.",
					})}
				</span>
			</div>
			{first !== undefined && (
				<Button
					variant="outline"
					size="sm"
					className="self-center"
					onClick={() => onGoTo(first)}
				>
					{t`Go to`}
				</Button>
			)}
		</div>
	);
}
