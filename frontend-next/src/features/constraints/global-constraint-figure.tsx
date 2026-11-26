import { useLingui } from "@lingui/react/macro";
import { shownNumber } from "@/lib/format-number";

/** One of a global constraint's results in its cell: a dash where it has none. */
export function GlobalConstraintFigure({
	figure,
}: {
	figure: number | boolean | null;
}) {
	const { t, i18n } = useLingui();
	if (figure === null) return <span className="text-foreground-faint">—</span>;
	if (typeof figure === "number") return shownNumber(i18n, figure);
	return figure ? <span className="text-brand">{t`Yes`}</span> : t`No`;
}
