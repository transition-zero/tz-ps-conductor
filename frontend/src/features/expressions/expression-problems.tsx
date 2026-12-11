import { useLingui } from "@lingui/react/macro";
import type { ConstraintCheckProblem } from "@tz-ps-conductor/sdk/generated/model";
import { spanOf } from "@/features/expressions/utils";
import { CheckIcon, CircleAlertIcon, TriangleAlertIcon } from "@/ui/icons";

// A status, always mounted, so each new verdict is announced once.
export function ExpressionProblems({
	id,
	text,
	problems,
	failure,
}: {
	id: string;
	text: string;
	problems: readonly ConstraintCheckProblem[] | undefined;
	failure?: { detail: string | undefined };
}) {
	const { t } = useLingui();
	const lead = (problem: ConstraintCheckProblem) => {
		const span = spanOf(text, problem);
		const token = span === undefined ? "" : text.slice(span.start, span.end);
		if (problem.severity === "error") {
			return token === "" ? t`Error:` : t`Error at ${token}:`;
		}
		return token === "" ? t`Warning:` : t`Warning at ${token}:`;
	};
	return (
		<div
			id={id}
			role="status"
			// Not `empty:hidden`: a hidden live region misses its first announcement.
			className="flex flex-col gap-1.5 text-foreground empty:sr-only"
		>
			{failure !== undefined && (
				<ExpressionProblemsFailure detail={failure.detail} />
			)}
			{failure === undefined && problems?.length === 0 && (
				<p className="flex items-center gap-1.5 text-success text-xs">
					<CheckIcon aria-hidden className="size-3.5 shrink-0" />
					{t`Checks out`}
				</p>
			)}
			{problems !== undefined && problems.length > 0 && (
				<ul className="flex flex-col gap-1.5 text-xs">
					{problems.map((problem) => {
						const error = problem.severity === "error";
						const Icon = error ? CircleAlertIcon : TriangleAlertIcon;
						return (
							<li
								key={`${problem.severity}:${problem.position}:${problem.message}`}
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
								<span className="sr-only">{`${lead(problem)} `}</span>
								<span className="wrap-anywhere">{problem.message}</span>
							</li>
						);
					})}
				</ul>
			)}
		</div>
	);
}

export function ExpressionProblemsFailure({
	detail,
}: {
	detail: string | undefined;
}) {
	const { t } = useLingui();
	return (
		<p className="flex items-center gap-1.5 text-muted-foreground text-xs">
			<CircleAlertIcon aria-hidden className="size-3.5 shrink-0" />
			{detail === undefined
				? t`Couldn't check: the server did not answer.`
				: t`Couldn't check: ${detail}`}
		</p>
	);
}
