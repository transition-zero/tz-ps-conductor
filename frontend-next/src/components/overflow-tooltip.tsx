import type { ReactElement } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

const isClipped = (element: Element | undefined) =>
	element !== undefined && element.scrollWidth > element.clientWidth;

/**
 * Shows `text` in a tooltip only while the element clips it. The element given as
 * `render` must be the one that clips: it needs `truncate` and a width to clip
 * against, such as a grid cell's or a flex parent's.
 */
export function OverflowTooltip({
	text,
	render,
}: {
	text: string;
	render: ReactElement;
}) {
	return (
		<Tooltip
			onOpenChange={(open, details) => {
				if (open && !isClipped(details.trigger)) details.cancel();
			}}
		>
			<TooltipTrigger render={render}>{text}</TooltipTrigger>
			<TooltipContent className="wrap-anywhere">{text}</TooltipContent>
		</Tooltip>
	);
}
