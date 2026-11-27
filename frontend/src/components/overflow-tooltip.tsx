import {
	type Dispatch,
	type ReactElement,
	type SetStateAction,
	useEffect,
	useState,
} from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/ui/tooltip";

const isClipped = (element: Element | null | undefined) =>
	element != null && element.scrollWidth > element.clientWidth;

/** A grid gives the focus to the cell, never to the element inside it. */
function useOpenWhileCellHasFocus(
	trigger: Element | null,
	setOpen: Dispatch<SetStateAction<boolean>>,
) {
	useEffect(() => {
		const cell = trigger?.closest('[role="gridcell"]');
		if (!cell) return;
		const open = () => setOpen(isClipped(trigger));
		const close = () => setOpen(false);
		cell.addEventListener("focusin", open);
		cell.addEventListener("focusout", close);
		return () => {
			cell.removeEventListener("focusin", open);
			cell.removeEventListener("focusout", close);
		};
	}, [trigger, setOpen]);
}

function useCloseOnceTextFits(
	trigger: Element | null,
	isOpen: boolean,
	setOpen: Dispatch<SetStateAction<boolean>>,
) {
	useEffect(() => {
		if (!isOpen || trigger === null) return;
		const observer = new ResizeObserver(() => {
			if (!isClipped(trigger)) setOpen(false);
		});
		observer.observe(trigger);
		return () => observer.disconnect();
	}, [isOpen, trigger, setOpen]);
}

function useClipped(trigger: Element | null, watch: boolean) {
	const [clipped, setClipped] = useState(false);
	useEffect(() => {
		if (!watch || trigger === null) return;
		const measure = () => setClipped(isClipped(trigger));
		measure();
		const resized = new ResizeObserver(measure);
		resized.observe(trigger);
		// A new text can overflow a box whose size does not change, which no resize reports.
		const edited = new MutationObserver(measure);
		edited.observe(trigger, {
			characterData: true,
			childList: true,
			subtree: true,
		});
		return () => {
			resized.disconnect();
			edited.disconnect();
		};
	}, [trigger, watch]);
	return clipped;
}

/**
 * Shows `text` in a tooltip only while the element clips it. The element given as
 * `render` must be the one that clips: it needs `truncate` and a width to clip
 * against, such as a grid cell's or a flex parent's. `focusable` makes an element
 * outside a grid a tab stop while it clips, so the keyboard can open it too.
 */
export function OverflowTooltip({
	text,
	render,
	focusable = false,
}: {
	text: string;
	render: ReactElement;
	focusable?: boolean;
}) {
	const [trigger, setTrigger] = useState<Element | null>(null);
	const [isOpen, setIsOpen] = useState(false);
	useOpenWhileCellHasFocus(trigger, setIsOpen);
	useCloseOnceTextFits(trigger, isOpen, setIsOpen);
	const clipped = useClipped(trigger, focusable);
	return (
		<Tooltip
			open={isOpen}
			onOpenChange={(open, details) => {
				if (open && !isClipped(details.trigger)) {
					details.cancel();
					return;
				}
				setIsOpen(open);
			}}
		>
			<TooltipTrigger
				ref={setTrigger}
				render={render}
				tabIndex={focusable && clipped ? 0 : undefined}
			>
				{text}
			</TooltipTrigger>
			<TooltipContent className="wrap-anywhere">{text}</TooltipContent>
		</Tooltip>
	);
}
