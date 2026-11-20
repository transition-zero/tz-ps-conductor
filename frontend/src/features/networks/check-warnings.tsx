import { WarningIcon } from "@phosphor-icons/react";
import type { ConstraintCheckProblem } from "@tz-ps-conductor/sdk/generated/model/constraintCheckProblem";

export function CheckWarnings({
	warnings,
}: {
	warnings: readonly ConstraintCheckProblem[];
}) {
	if (warnings.length === 0) {
		return null;
	}
	return (
		<ul aria-label="Warnings" className="grid gap-1 text-sm">
			{warnings.map((warning) => (
				<li
					key={`${warning.position}:${warning.message}`}
					className="flex items-start gap-1 text-warning"
				>
					<WarningIcon
						aria-hidden
						className="mt-0.5 size-4 shrink-0 text-warning-accent"
					/>
					{warning.message}
				</li>
			))}
		</ul>
	);
}
