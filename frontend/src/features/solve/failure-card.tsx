import { useLingui } from "@lingui/react/macro";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { useFailureWords } from "@/features/runs/use-failure-words";
import { CopyButton } from "@/features/solve/copy-button";
import { CircleAlertIcon } from "@/ui/icons";

export function FailureCard({ run }: { run: Run }) {
	const { t } = useLingui();
	const words = useFailureWords();
	const reason =
		run.failure_reason == null ? undefined : words[run.failure_reason];
	const error = run.error ?? "";
	return (
		<section
			aria-labelledby="failure-card-title"
			className="flex flex-col gap-1 rounded-xl border border-transparent bg-card px-4 py-3"
		>
			<h2
				id="failure-card-title"
				className="flex min-h-6.5 items-center gap-2 font-semibold"
			>
				<CircleAlertIcon className="size-4 text-destructive" />
				{reason?.title ?? t`The run failed`}
			</h2>
			{reason && (
				<p className="text-sm text-foreground-secondary">{reason.meaning}</p>
			)}
			{error !== "" && (
				<div className="relative mt-1">
					<pre className="rounded-lg border border-destructive/25 bg-destructive/5 py-2 ps-3 pe-10 font-mono text-sm wrap-anywhere whitespace-pre-wrap text-destructive">
						{error}
					</pre>
					<CopyButton
						text={error}
						label={t`Copy the error`}
						className="absolute top-1.5 end-1.5"
					/>
				</div>
			)}
		</section>
	);
}
