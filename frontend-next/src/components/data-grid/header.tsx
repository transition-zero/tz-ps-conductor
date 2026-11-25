import type { CustomInnerHeaderProps } from "ag-grid-react";
import type { ReactNode } from "react";

export function ColumnHeader({
	displayName,
	hint,
	end,
}: CustomInnerHeaderProps & {
	hint?: string;
	end?: ReactNode;
}) {
	return (
		<span className="flex min-w-0 items-center gap-1.5">
			<span className="truncate" title={hint}>
				{displayName}
			</span>
			{end}
		</span>
	);
}
