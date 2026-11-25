import { useLingui } from "@lingui/react/macro";
import type { ConstraintCheckProblem } from "@tz-ps-conductor/sdk/generated/model";
import { CheckIcon, CircleAlertIcon, TriangleAlertIcon } from "@/ui/icons";

/** The check's verdict under the box: "Checks out", or each problem. Nothing until it has one. */
export function ExpressionProblems({
	problems,
}: {
	problems: readonly ConstraintCheckProblem[] | undefined;
}) {
	const { t } = useLingui();
	if (problems === undefined) return null;
	if (problems.length === 0) {
		return (
			<p className="flex items-center gap-1.5 text-success text-xs">
				<CheckIcon aria-hidden className="size-3.5 shrink-0" />
				{t`Checks out`}
			</p>
		);
	}
	return (
		<ul aria-label={t`Problems`} className="flex flex-col gap-1.5 text-xs">
			{problems.map(({ severity, message, position }) => {
				const error = severity === "error";
				const Icon = error ? CircleAlertIcon : TriangleAlertIcon;
				return (
					<li
						key={`${severity}:${position}:${message}`}
						className="flex items-start gap-1.5"
					>
						<Icon
							aria-hidden
							className={
								error
									? "mt-px size-3.5 shrink-0 text-destructive"
									: "mt-px size-3.5 shrink-0 text-warning"
							}
						/>
						<span className="sr-only">{`${error ? t`Error` : t`Warning`}: `}</span>
						<span className="wrap-anywhere">{message}</span>
					</li>
				);
			})}
		</ul>
	);
}
