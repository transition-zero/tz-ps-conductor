import { CaretUpDownIcon } from "@phosphor-icons/react";
import { cn } from "cn";
import {
	type ComponentProps,
	createContext,
	type ReactNode,
	useContext,
	useState,
} from "react";
import { Button } from "#/ui/components/button";
import { CommandItem } from "#/ui/components/command";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/ui/components/popover";

// Observes the text because a child component can change it without re-attaching the ref.
export function titleFromText(element: HTMLElement | null) {
	if (element === null) {
		return;
	}
	const sync = () => {
		element.title = element.textContent ?? "";
	};
	sync();
	const observer = new MutationObserver(sync);
	observer.observe(element, {
		childList: true,
		characterData: true,
		subtree: true,
	});
	return () => observer.disconnect();
}

export function CrumbText({ children }: { children: ReactNode }) {
	return (
		<span className="truncate" ref={titleFromText}>
			{children}
		</span>
	);
}

const ClosePicker = createContext<() => void>(() => {});

// With a label the trigger reads as the crumb's text with the caret after it, is named
// by that text and marks the current page; without one it is the caret alone, beside the
// crumb's text or link, named by `triggerLabel`.
export function CrumbPicker({
	label,
	triggerLabel,
	contentClassName,
	children,
}: {
	label?: ReactNode;
	triggerLabel: string;
	contentClassName?: string;
	children: ReactNode;
}) {
	const [open, setOpen] = useState(false);

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				render={
					<Button
						variant="ghost"
						size={label === undefined ? "icon-xs" : "sm"}
						aria-label={label === undefined ? triggerLabel : undefined}
						aria-current={label === undefined ? undefined : "page"}
						className={
							label === undefined
								? undefined
								: "h-auto min-w-0 shrink px-2 py-1 font-semibold text-base"
						}
					/>
				}
			>
				{label === undefined ? undefined : <CrumbText>{label}</CrumbText>}
				<CaretUpDownIcon className="shrink-0" />
			</PopoverTrigger>
			<PopoverContent
				align="start"
				aria-label={triggerLabel}
				className={cn("w-64 p-0", contentClassName)}
			>
				<ClosePicker.Provider value={() => setOpen(false)}>
					{children}
				</ClosePicker.Provider>
			</PopoverContent>
		</Popover>
	);
}

export function PickerItem({
	current,
	currentNote = "current",
	onSelect,
	children,
	...props
}: Omit<ComponentProps<typeof CommandItem>, "onSelect"> & {
	current?: boolean;
	currentNote?: string;
	onSelect: () => void;
}) {
	const close = useContext(ClosePicker);

	return (
		<CommandItem
			data-checked={current}
			onSelect={() => {
				close();
				onSelect();
			}}
			{...props}
		>
			{children}
			{current && (
				<>
					{" "}
					<span className="sr-only">({currentNote})</span>
				</>
			)}
		</CommandItem>
	);
}
