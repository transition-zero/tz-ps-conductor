import type { CustomInnerHeaderProps } from "ag-grid-react";
import type { ReactNode } from "react";

export function ColumnHeader({
	displayName,
	unit,
	hint,
	end,
}: CustomInnerHeaderProps & {
	unit?: string;
	hint?: string;
	end?: ReactNode;
}) {
	return (
		<span className="flex min-w-0 items-center gap-1.5">
			<span className="truncate" title={hint}>
				{displayName}
			</span>
			{unit !== undefined && (
				<span className="shrink-0 text-xs font-normal text-foreground-faint">
					{unit}
				</span>
			)}
			{end}
		</span>
	);
}
