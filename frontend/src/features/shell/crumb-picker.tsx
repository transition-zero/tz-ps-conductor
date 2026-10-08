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

const ClosePicker = createContext<() => void>(() => {});

// With a label the trigger reads as the crumb's text with the caret after it, for the
// crumb of the page it names; without one it is the caret alone, beside a link.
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
						aria-label={triggerLabel}
						className={
							label === undefined
								? undefined
								: "h-auto px-2 py-1 font-normal text-sm"
						}
					/>
				}
			>
				{label}
				<CaretUpDownIcon />
			</PopoverTrigger>
			<PopoverContent
				align="start"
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
	onSelect,
	children,
	...props
}: Omit<ComponentProps<typeof CommandItem>, "onSelect"> & {
	current?: boolean;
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
					<span className="sr-only">(current)</span>
				</>
			)}
		</CommandItem>
	);
}
