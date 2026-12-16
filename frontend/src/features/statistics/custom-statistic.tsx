import { useLingui } from "@lingui/react/macro";
import type {
	DerivedValue,
	DerivedValueResult,
} from "@tz-ps-conductor/sdk/generated/model";
import { type ReactNode, useId } from "react";
import { CustomStatisticValue } from "@/features/statistics/custom-statistic-value";
import {
	statisticCsv,
	statisticFileName,
} from "@/features/statistics/derived-values";
import { saveFile } from "@/lib/save-file";
import { Button } from "@/ui/button";
import { Download } from "@/ui/icons";

export interface CustomStatisticProps {
	network: string;
	statistic: DerivedValue;
	// Undefined while the version holds no results to read.
	outcome: Pick<DerivedValueResult, "value" | "problem"> | undefined;
	timesteps: readonly string[];
	actions?: ReactNode;
}

export function CustomStatistic({
	network,
	statistic: { name, expression, unit = "", description = "" },
	outcome,
	timesteps,
	actions,
}: CustomStatisticProps) {
	const { t } = useLingui();
	const headingId = useId();
	const value = outcome?.value ?? null;
	const unitShownBelow =
		value !== null &&
		!outcome?.problem &&
		(value.dimensions.length === 0 || value.rows.length > 0);
	return (
		<article
			aria-labelledby={headingId}
			className="flex flex-col gap-3 rounded-xl border p-4"
		>
			<header className="flex flex-wrap items-start gap-3">
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<div className="flex items-baseline gap-2">
						<h3 id={headingId} className="font-medium">
							{name}
						</h3>
						{!unitShownBelow && unit !== "" && (
							<span className="text-foreground-secondary text-xs">{unit}</span>
						)}
					</div>
					<code className="break-words font-mono text-foreground-secondary text-xs">
						{expression}
					</code>
					{description !== "" && (
						<p className="text-foreground-secondary text-sm">{description}</p>
					)}
				</div>
				{value !== null && (
					<Button
						variant="outline"
						size="sm"
						aria-label={t`Export CSV for ${name}`}
						onClick={() =>
							saveFile(
								statisticFileName(network, name),
								new Blob([statisticCsv(name, unit, value, timesteps)], {
									type: "text/csv",
								}),
							)
						}
					>
						<Download data-icon="inline-start" />
						{t`Export CSV`}
					</Button>
				)}
				{actions}
			</header>
			{outcome?.problem ? (
				<p className="text-destructive text-sm">{outcome.problem.message}</p>
			) : (
				value !== null && (
					<CustomStatisticValue
						name={name}
						unit={unit}
						value={value}
						timesteps={timesteps}
					/>
				)
			)}
		</article>
	);
}
