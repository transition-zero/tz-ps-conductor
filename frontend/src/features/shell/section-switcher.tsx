import { useNavigate } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Command, CommandGroup, CommandList } from "#/ui/components/command";
import { CrumbPicker, PickerItem } from "./crumb-picker";
import { SECTIONS, type Section } from "./section";

export function SectionSwitcher({
	current,
	label,
}: {
	current: Section;
	label?: ReactNode;
}) {
	const navigate = useNavigate();

	return (
		<CrumbPicker
			label={label}
			triggerLabel="Switch section"
			contentClassName="w-48"
		>
			<Command label="Sections">
				<CommandList>
					<CommandGroup>
						{SECTIONS.map(({ section, label, to }) => (
							<PickerItem
								key={section}
								value={section}
								current={section === current}
								onSelect={() => void navigate({ to })}
							>
								{label}
							</PickerItem>
						))}
					</CommandGroup>
				</CommandList>
			</Command>
		</CrumbPicker>
	);
}
