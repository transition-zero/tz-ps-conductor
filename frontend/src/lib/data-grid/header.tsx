import type { CustomInnerHeaderProps } from "ag-grid-react";
import type { ReactNode } from "react";

export function SubtitledHeader({
	displayName,
	subtitle,
	hint,
	end,
	wrap = false,
}: CustomInnerHeaderProps & {
	subtitle?: string;
	hint?: string;
	end?: ReactNode;
	wrap?: boolean;
}) {
	const title = (
		<span className="flex min-w-0 flex-col leading-tight" title={hint}>
			<span className={wrap ? "whitespace-normal text-[11px]" : "truncate"}>
				{displayName}
			</span>
			{subtitle !== undefined && (
				<span className="truncate text-[11px] text-muted-foreground">
					{subtitle}
				</span>
			)}
		</span>
	);
	if (end === undefined) {
		return title;
	}
	return (
		<span className="flex min-w-0 flex-1 items-center justify-between gap-2">
			{title}
			{/* biome-ignore lint/a11y/noStaticElementInteractions: stops a click on the control sorting the column */}
			{/* biome-ignore lint/a11y/useKeyWithClickEvents: the control inside takes the key */}
			<span className="shrink-0" onClick={(event) => event.stopPropagation()}>
				{end}
			</span>
		</span>
	);
}
