import { useLingui } from "@lingui/react/macro";
import type {
	DerivedValue,
	DerivedValueResult,
} from "@tz-ps-conductor/sdk/generated/model";
import { CustomStatisticValue } from "@/features/statistics/custom-statistic-value";
import { statisticCsv } from "@/features/statistics/derived-values";
import { saveFile } from "@/lib/save-file";
import { Button } from "@/ui/button";
import { Download } from "@/ui/icons";

export interface CustomStatisticProps {
	network: string;
	statistic: DerivedValue;
	// Undefined while the version's results are not read, which `unread` then explains.
	outcome: Pick<DerivedValueResult, "value" | "problem"> | undefined;
	unread?: string;
	timesteps: readonly string[];
}

export function CustomStatistic({
	network,
	statistic: { name, expression, unit = "", description = "" },
	outcome,
	unread,
	timesteps,
}: CustomStatisticProps) {
	const { t } = useLingui();
	const value = outcome?.value ?? null;
	return (
		<article
			aria-label={name}
			className="flex flex-col gap-3 rounded-xl border p-4"
		>
			<header className="flex flex-wrap items-start gap-3">
				<div className="flex min-w-0 flex-1 flex-col gap-1">
					<h3 className="font-medium">{name}</h3>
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
								`${network}-${name}.csv`,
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
			</header>
			{outcome === undefined ? (
				<p className="text-foreground-secondary text-sm">{unread}</p>
			) : outcome.problem !== null ? (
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
