import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type {
	Figures,
	ShownResult,
} from "@/features/constraints/constraint-results";
import { shownNumber } from "@/lib/format-number";
import { cn } from "@/lib/utils";

export interface ConstraintResultFigureProps {
	result: ShownResult | undefined;
	field: keyof Figures;
	onOpenCells: () => void;
}

// A constraint's figure, or the summary of its cells, which opens them.
export function ConstraintResultFigure({
	result,
	field,
	onOpenCells,
}: ConstraintResultFigureProps) {
	const { t, i18n } = useLingui();
	const faint = (text: string) => (
		<span className="text-foreground-faint">{text}</span>
	);
	if (result?.kind === "note")
		return field === "value" ? (
			<span title={result.text} className="block min-w-0 truncate text-start">
				{result.text}
			</span>
		) : null;
	if (result?.kind === "not-stored")
		return field === "binding" ? faint(t`Duals not stored`) : faint("—");
	if (result?.kind === "cells") {
		const count = result.cells.length;
		const opens = (label: string, dim = false) => (
			<>
				<button
					type="button"
					tabIndex={-1}
					onClick={onOpenCells}
					className={cn(
						"outline-none hover:text-foreground hover:underline",
						dim && "text-foreground-faint",
					)}
				>
					{label}
				</button>
				<span className="sr-only">{t`Enter shows its cells`}</span>
			</>
		);
		if (field === "value")
			return opens(plural(count, { one: "# cell", other: "# cells" }));
		if (field === "binding") {
			const binds = i18n.number(result.binds);
			const of = i18n.number(count);
			return (
				<span className={cn(result.binds > 0 && "text-brand")}>
					{opens(t`${binds} of ${of}`)}
				</span>
			);
		}
		const least = field === "slack" ? result.slack : result.dual;
		return opens(
			least === null ? "—" : t`min ${shownNumber(i18n, least)}`,
			least === null,
		);
	}
	const figure = result?.kind === "one" ? result.figures[field] : null;
	if (figure === null) return faint("—");
	if (typeof figure === "number") return shownNumber(i18n, figure);
	return figure ? <span className="text-brand">{t`Yes`}</span> : t`No`;
}
