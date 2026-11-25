import type { ReactElement } from "react";
import { useState } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

/**
 * Shows `text` in a tooltip while the element is too narrow to show all of it. Give
 * `render` an element that truncates, such as one with the `truncate` class.
 *
 * @example
 * <OverflowTooltip text={name} render={<span className="truncate" />} />
 */
export function OverflowTooltip({
	text,
	render,
}: {
	text: string;
	render: ReactElement;
}) {
	const [isClipped, setIsClipped] = useState(false);
	const measure = ({ currentTarget }: { currentTarget: HTMLElement }) =>
		setIsClipped(currentTarget.scrollWidth > currentTarget.clientWidth);
	return (
		<Tooltip>
			<TooltipTrigger render={render} onFocus={measure} onMouseEnter={measure}>
				{text}
			</TooltipTrigger>
			{isClipped && <TooltipContent>{text}</TooltipContent>}
		</Tooltip>
	);
}
