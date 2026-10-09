import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { CrumbPicker, PickerItem } from "#/features/shell/crumb-picker";
import { getListFrameworksQueryOptions } from "#/sdk/generated/registry/registry";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandList,
} from "#/ui/components/command";

export function FrameworkPicker({
	current,
	label,
}: {
	current: string;
	label?: ReactNode;
}) {
	const navigate = useNavigate();
	const { data } = useQuery(getListFrameworksQueryOptions());

	if (data === undefined || data.items.length < 2) {
		return label === undefined ? null : (
			<span aria-current="page" className="px-2 py-1 text-foreground">
				{label}
			</span>
		);
	}

	return (
		<CrumbPicker label={label} triggerLabel="Switch framework">
			<Command label="Filter frameworks">
				<CommandInput placeholder="Filter frameworks" />
				<CommandList>
					<CommandEmpty>No frameworks match.</CommandEmpty>
					<CommandGroup>
						{data.items.map(({ name }) => (
							<PickerItem
								key={name}
								value={name}
								current={name === current}
								onSelect={() =>
									void navigate({
										to: "/frameworks/$framework",
										params: { framework: name },
									})
								}
							>
								{name}
							</PickerItem>
						))}
					</CommandGroup>
				</CommandList>
			</Command>
		</CrumbPicker>
	);
}
