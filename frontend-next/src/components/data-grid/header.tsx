import type { CustomInnerHeaderProps } from "ag-grid-react";
import type { ReactNode } from "react";

// With `end`, the theme lays the header out as one row: the name, then `end`, the
// column's filter and its sort indicator at the cell's right edge. See `overrides`.
export function ColumnHeader({
	displayName,
	hint,
	end,
}: CustomInnerHeaderProps & {
	hint?: string;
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
			<span className="column-header-name truncate" title={hint}>
				{displayName}
			</span>
			{end !== undefined && <span className="column-header-help">{end}</span>}
		</span>
	);
}
