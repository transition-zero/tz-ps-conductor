import { useLingui } from "@lingui/react/macro";
import { problemOf } from "@/lib/errors";

export function ResultsExpired({
	error,
	earlier,
}: {
	error: unknown;
	earlier: boolean;
}) {
	const { t } = useLingui();
	return (
		<div role="alert" className="flex flex-col gap-1 rounded-lg border p-4">
			<p className="font-medium">{t`This solve's results are no longer kept`}</p>
			<p className="text-sm text-foreground-secondary">
				{problemOf(error)?.detail}
			</p>
			{!earlier && (
				<p className="text-sm text-foreground-secondary">
					{t`Solve the network again to see its statistics.`}
				</p>
			)}
		</div>
	);
}
