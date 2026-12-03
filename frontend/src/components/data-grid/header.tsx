import type { CustomInnerHeaderProps } from "ag-grid-react";
import type { ReactNode } from "react";

// With `badge` or `end`, the header is one row: the name, `badge`, `end`, the column's
// filter and its sort indicator at the cell's right edge; the sheet theme puts the filter
// before `end`. The theme orders the grid's own parts around `column-header-end`,
// `column-header-badge` and `column-header-help`.
export function ColumnHeader({
	displayName,
	hint,
	start,
	badge,
	end,
}: CustomInnerHeaderProps & {
	hint?: string;
	start?: ReactNode;
	badge?: ReactNode;
	end?: ReactNode;
}) {
	return (
		<span
			className={
				badge === undefined && end === undefined
					? "flex min-w-0 items-center gap-1.5"
					: "column-header-end"
			}
		>
			{start}
			<span className="column-header-name truncate" title={hint}>
				{displayName}
			</span>
			{badge !== undefined && (
				<span className="column-header-badge">{badge}</span>
			)}
			{end !== undefined && <span className="column-header-help">{end}</span>}
		</span>
	);
}
