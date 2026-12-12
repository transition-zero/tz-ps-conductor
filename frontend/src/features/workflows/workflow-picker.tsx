import { useLingui } from "@lingui/react/macro";
import { type ReactNode, useState } from "react";
import { cn } from "@/lib/utils";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandSeparator,
	CommandShortcut,
} from "@/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/ui/popover";

export interface WorkflowPickerItem {
	key: string;
	label: ReactNode;
	// Matched by the search box; the label's text when it is a string.
	keywords?: string[];
	detail?: string;
	isCode?: boolean;
	className?: string;
	// Keeps the list open, as a row that shows more rows does.
	keepsOpen?: boolean;
	isDisabled?: boolean;
	onSelect: () => void;
}

export interface WorkflowPickerGroup {
	heading?: string;
	items: WorkflowPickerItem[];
}

// A row's value is its unique key, which may name its group; a search reads only its words.
const findByKeywords = (_: string, search: string, keywords?: string[]) =>
	(keywords ?? []).some((keyword) =>
		keyword.toLowerCase().includes(search.trim().toLowerCase()),
	)
		? 1
		: 0;

export function WorkflowPicker({
	id,
	label,
	placeholder,
	groups,
	footer = [],
	className,
	children,
	onTyped,
	finalFocus,
	invalid = false,
	describedBy,
}: {
	id?: string;
	label: string;
	placeholder: string;
	groups: WorkflowPickerGroup[];
	footer?: WorkflowPickerItem[];
	finalFocus?: () => HTMLElement | boolean;
	className?: string;
	invalid?: boolean;
	describedBy?: string;
	children: ReactNode;
	// Offers the text typed in the search box as a choice of its own.
	onTyped?: {
		label: (text: string) => string;
		onSelect: (text: string) => void;
		// The label of a typed text that may not be chosen, shown disabled.
		refusal?: (text: string) => string | undefined;
	};
}) {
	const { t } = useLingui();
	const [open, setOpen] = useState(false);
	const [search, setSearch] = useState("");
	const row = (item: WorkflowPickerItem) => (
		<CommandItem
			key={item.key}
			value={item.key}
			disabled={item.isDisabled}
			keywords={
				item.keywords ??
				(typeof item.label === "string" ? [item.label] : undefined)
			}
			onSelect={() => {
				item.onSelect();
				if (item.keepsOpen) return;
				setOpen(false);
				setSearch("");
			}}
			className={cn("h-8 rounded-md px-2 text-sm", item.className)}
		>
			<span className={cn("truncate", item.isCode && "font-mono text-xs")}>
				{item.label}
			</span>
			{item.detail !== undefined && (
				<CommandShortcut className="text-xs tracking-normal">
					{item.detail}
				</CommandShortcut>
			)}
		</CommandItem>
	);
	const typed = search.trim();
	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) setSearch("");
			}}
		>
			<PopoverTrigger
				id={id}
				aria-label={label}
				aria-invalid={invalid || undefined}
				aria-describedby={describedBy}
				className={className}
			>
				{children}
			</PopoverTrigger>
			<PopoverContent
				align="start"
				className="w-72 gap-0 p-0"
				finalFocus={finalFocus}
			>
				<Command filter={findByKeywords}>
					<CommandInput
						placeholder={placeholder}
						value={search}
						onValueChange={setSearch}
						className="text-sm"
					/>
					<CommandList className="px-1.5 pb-1.5">
						<CommandEmpty className="py-4 text-sm">{t`Nothing matches.`}</CommandEmpty>
						{groups
							.filter((group) => group.items.length > 0)
							.map((group, index) => (
								<CommandGroup
									key={group.heading ?? index}
									heading={group.heading}
									className="**:[[cmdk-group-heading]]:pt-2 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:text-foreground-faint"
								>
									{group.items.map(row)}
								</CommandGroup>
							))}
						{onTyped !== undefined && typed !== "" && (
							<CommandGroup>
								{row({
									key: `typed:${typed}`,
									label: onTyped.refusal?.(typed) ?? onTyped.label(typed),
									keywords: [typed],
									isDisabled: onTyped.refusal?.(typed) !== undefined,
									onSelect: () => onTyped.onSelect(typed),
								})}
							</CommandGroup>
						)}
						{footer.length > 0 && (
							<>
								<CommandSeparator className="mx-0 my-1" />
								<CommandGroup forceMount>{footer.map(row)}</CommandGroup>
							</>
						)}
					</CommandList>
				</Command>
			</PopoverContent>
		</Popover>
	);
}
