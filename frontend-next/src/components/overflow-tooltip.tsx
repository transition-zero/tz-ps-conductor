import { type ReactElement, useRef, useState } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

/**
 * Shows `text` in a tooltip only while the element clips it. The element given as
 * `render` must be the one that clips, such as one with the `truncate` class.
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
	// Base UI types the trigger as a button; the rendered element is a link or a span.
	const trigger = useRef<HTMLButtonElement>(null);
	const [isOpen, setIsOpen] = useState(false);
	const clips = () => {
		const element = trigger.current;
		return element !== null && element.scrollWidth > element.clientWidth;
	};
	return (
		<Tooltip open={isOpen} onOpenChange={(open) => setIsOpen(open && clips())}>
			<TooltipTrigger ref={trigger} render={render}>
				{text}
			</TooltipTrigger>
			<TooltipContent className="wrap-anywhere">{text}</TooltipContent>
		</Tooltip>
	);
}
