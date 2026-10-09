import { CaretUpDownIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { CRUMB_TRIGGER } from "#/features/shell/crumb-trigger";
import { getListFrameworksQueryOptions } from "#/sdk/generated/registry/registry";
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

export function FrameworkPicker({
	current,
	label,
}: {
	current: string;
	label?: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const navigate = useNavigate();
	const { data } = useQuery(getListFrameworksQueryOptions());

	if (data === undefined || data.items.length < 2) {
		return label === undefined ? null : (
			<span aria-current="page" className="px-2 py-1 text-foreground">
				{label}
			</span>
		);
	}

	const pick = (framework: string) => {
		setOpen(false);
		void navigate({ to: "/frameworks/$framework", params: { framework } });
	};

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger
				render={
					<Button
						variant="ghost"
						size={label === undefined ? "icon-xs" : "sm"}
						aria-label={label === undefined ? "Switch framework" : undefined}
						aria-current={label === undefined ? undefined : "page"}
						className={label === undefined ? undefined : CRUMB_TRIGGER}
					/>
				}
			>
				{label}
				<CaretUpDownIcon />
			</PopoverTrigger>
			<PopoverContent align="start" className="w-64 p-0">
				<Command label="Filter frameworks">
					<CommandInput placeholder="Filter frameworks" />
					<CommandList>
						<CommandEmpty>No frameworks match.</CommandEmpty>
						<CommandGroup>
							{data.items.map(({ name }) => (
								<CommandItem
									key={name}
									value={name}
									data-checked={name === current}
									onSelect={() => pick(name)}
								>
									{name}
									{name === current && (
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
