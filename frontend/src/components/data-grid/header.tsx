import type { CustomInnerHeaderProps } from "ag-grid-react";
import type { ReactNode } from "react";

// With `badge`, `filter` or `end`, the header is one row: the name, `badge`, `filter`,
// `end`, the grid's own filter and its sort indicator at the cell's right edge; the sheet
// theme puts the grid's filter before `end`. The theme orders the grid's own parts around
// `column-header-end`, `column-header-badge`, `column-header-filter` and
// `column-header-help`.
export function ColumnHeader({
	displayName,
	hint,
	start,
	badge,
	filter,
	end,
}: CustomInnerHeaderProps & {
	hint?: string;
	start?: ReactNode;
	badge?: ReactNode;
	filter?: ReactNode;
	end?: ReactNode;
}) {
	return (
		<span
			className={
				badge === undefined && filter === undefined && end === undefined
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
			{filter !== undefined && (
				<span className="column-header-filter">{filter}</span>
			)}
			{end !== undefined && <span className="column-header-help">{end}</span>}
		</span>
	);
}
