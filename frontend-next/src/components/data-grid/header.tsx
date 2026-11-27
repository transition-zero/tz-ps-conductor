import type { CustomInnerHeaderProps } from "ag-grid-react";
import type { ReactNode } from "react";

// With `end`, the header is one row: the name, then `end`, the column's filter and its
// sort indicator at the cell's right edge. The theme orders the grid's own parts around
// `column-header-end` and `column-header-help`.
export function ColumnHeader({
	displayName,
	hint,
	start,
	end,
}: CustomInnerHeaderProps & {
	hint?: string;
	start?: ReactNode;
	end?: ReactNode;
}) {
	return (
		<span
			className={
				end === undefined
					? "flex min-w-0 items-center gap-1.5"
					: "column-header-end"
			}
		>
			{start}
			<span className="column-header-name truncate" title={hint}>
				{displayName}
			</span>
			{end !== undefined && <span className="column-header-help">{end}</span>}
		</span>
	);
}
