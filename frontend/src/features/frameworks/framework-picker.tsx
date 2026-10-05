import { CaretUpDownIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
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

export function FrameworkPicker({ current }: { current: string }) {
	const [open, setOpen] = useState(false);
	const navigate = useNavigate();
	const { data } = useQuery(getListFrameworksQueryOptions());

	if (data === undefined || data.items.length < 2) {
		return null;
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
						size="icon-xs"
						aria-label="Switch framework"
					/>
				}
			>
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
