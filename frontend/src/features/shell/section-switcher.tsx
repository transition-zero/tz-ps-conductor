import { CaretUpDownIcon } from "@phosphor-icons/react";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { Button } from "#/ui/components/button";
import {
	Command,
	CommandGroup,
	CommandItem,
	CommandList,
} from "#/ui/components/command";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/ui/components/popover";
import { CRUMB_TRIGGER } from "./crumb-trigger";
import { SECTIONS, type Section } from "./section";

export function SectionSwitcher({
	current,
	label,
}: {
	current: Section;
	label?: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const navigate = useNavigate();

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				render={
					<Button
						variant="ghost"
						size={label === undefined ? "icon-xs" : "sm"}
						aria-label={label === undefined ? "Switch section" : undefined}
						aria-current={label === undefined ? undefined : "page"}
						className={label === undefined ? undefined : CRUMB_TRIGGER}
					/>
				}
			>
				{label}
				<CaretUpDownIcon />
			</PopoverTrigger>
			<PopoverContent align="start" className="w-48 p-0">
				<Command label="Sections">
					<CommandList>
						<CommandGroup>
							{SECTIONS.map(({ section, label, to }) => (
								<CommandItem
									key={section}
									value={section}
									data-checked={section === current}
									onSelect={() => {
										setOpen(false);
										void navigate({ to });
									}}
								>
									{label}
									{section === current && (
										<>
											{" "}
											<span className="sr-only">(current)</span>
										</>
									)}
								</CommandItem>
							))}
						</CommandGroup>
					</CommandList>
				</Command>
			</PopoverContent>
		</Popover>
	);
}
