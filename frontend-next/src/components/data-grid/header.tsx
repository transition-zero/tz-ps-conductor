import type { CustomInnerHeaderProps } from "ag-grid-react";

export function UnitHeader({
	displayName,
	unit,
}: CustomInnerHeaderProps & { unit: string }) {
	return (
		<span className="flex min-w-0 items-baseline gap-1.5">
			<span className="truncate">{displayName}</span>
			<span className="shrink-0 text-xs font-normal text-foreground-faint">
				{unit}
			</span>
		</span>
	);
}
