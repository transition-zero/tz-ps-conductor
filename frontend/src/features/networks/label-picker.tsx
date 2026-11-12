import { CaretDownIcon } from "@phosphor-icons/react";
import { cn } from "cn";
import { useMemo, useState } from "react";
import { formatCount } from "#/lib/format-number";
import { Button } from "#/ui/components/button";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
} from "#/ui/components/command";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/ui/components/popover";

const LISTED = 50;

// An axis can hold 100,000 labels, so this filters them itself and renders at most
// LISTED; cmdk's own filter would score and mount every one.
export function LabelPicker({
	id,
	labels,
	value,
	onChange,
	className,
	"aria-invalid": invalid,
	"aria-describedby": describedBy,
}: {
	id: string;
	labels: readonly string[];
	value: string;
	onChange: (label: string) => void;
	className?: string;
	"aria-invalid"?: boolean;
	"aria-describedby"?: string;
}) {
	const [open, setOpen] = useState(false);
	const [search, setSearch] = useState("");
	const typed = search.trim().toLowerCase();
	const matches = useMemo(
		() =>
			typed === ""
				? labels
				: labels.filter((label) => label.toLowerCase().includes(typed)),
		[labels, typed],
	);

	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) {
					setSearch("");
				}
			}}
		>
			<PopoverTrigger
				id={id}
				role="combobox"
				aria-invalid={invalid}
				aria-describedby={describedBy}
				render={
					<Button
						type="button"
						variant="outline"
						className={cn(
							"w-full justify-between font-mono font-normal",
							className,
						)}
					/>
				}
			>
				<span className="truncate">{value}</span>
				<CaretDownIcon className="size-4 text-muted-foreground" />
			</PopoverTrigger>
			<PopoverContent align="start" className="w-(--anchor-width) p-1">
				<Command
					shouldFilter={false}
					className="rounded-md! p-0"
					label="Find a timestep"
				>
					<CommandInput
						value={search}
						onValueChange={setSearch}
						placeholder="Type part of a timestep"
					/>
					<CommandList>
						<CommandEmpty>No timestep matches.</CommandEmpty>
						<CommandGroup>
							{matches.slice(0, LISTED).map((label) => (
								<CommandItem
									key={label}
									value={label}
									data-checked={label === value}
									className="font-mono"
									onSelect={() => {
										onChange(label);
										setOpen(false);
										setSearch("");
									}}
								>
									{label}
								</CommandItem>
							))}
						</CommandGroup>
					</CommandList>
					{matches.length > LISTED && (
						<p className="px-2 py-1.5 text-muted-foreground text-xs">
							{`Showing ${LISTED} of ${formatCount(matches.length)} timesteps. Type to narrow.`}
						</p>
					)}
				</Command>
			</PopoverContent>
		</Popover>
	);
}
