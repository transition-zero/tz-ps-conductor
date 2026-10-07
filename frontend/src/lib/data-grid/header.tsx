import type { CustomInnerHeaderProps } from "ag-grid-react";

export function SubtitledHeader({
	displayName,
	subtitle,
}: CustomInnerHeaderProps & { subtitle: string }) {
	return (
		<span className="flex min-w-0 flex-col leading-tight">
			<span className="truncate">{displayName}</span>
			<span className="truncate text-[11px] text-muted-foreground/80">
				{subtitle}
			</span>
		</span>
	);
}
