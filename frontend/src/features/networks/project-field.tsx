import { CaretUpDownIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { ProjectsBoundary } from "#/features/explorer/projects-boundary";
import { FieldControl } from "#/features/forms/field-message";
import { projectLabel } from "#/features/projects/reserved-project";
import { ProjectPickerList } from "#/features/shell/project-picker";
import { Button } from "#/ui/components/button";
import { Field, FieldLabel } from "#/ui/components/field";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/ui/components/popover";
import { Skeleton } from "#/ui/components/skeleton";

// With `onCreate`, an undefined project reads as New project and the picker offers
// it; without, an empty project reads as `placeholder`.
export function ProjectField({
	id,
	label,
	project,
	disabled,
	error,
	warning,
	placeholder = "Select a project",
	onChange,
	onCreate,
}: {
	id: string;
	label: string;
	project: string | undefined;
	disabled: boolean;
	error?: string;
	warning?: string;
	placeholder?: string;
	onChange: (project: string) => void;
	onCreate?: () => void;
}) {
	const [open, setOpen] = useState(false);
	const choose = (next: () => void) => {
		setOpen(false);
		next();
	};

	return (
		<Field data-invalid={error !== undefined}>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<Popover open={open} onOpenChange={setOpen}>
				<FieldControl error={error} warning={warning}>
					<PopoverTrigger
						id={id}
						role="combobox"
						disabled={disabled}
						render={
							<Button
								variant="outline"
								className="w-full justify-between font-normal"
							/>
						}
					>
						<span className="truncate">
							{project === undefined
								? "New project"
								: project === ""
									? placeholder
									: projectLabel(project)}
						</span>
						<CaretUpDownIcon className="text-muted-foreground" />
					</PopoverTrigger>
				</FieldControl>
				<PopoverContent align="start" aria-label={label} className="w-64 p-0">
					<ProjectsBoundary fallback={<Skeleton className="m-2 h-8" />}>
						<ProjectPickerList
							current={project ?? ""}
							currentNote="selected"
							onPick={(picked) => choose(() => onChange(picked))}
							onCreate={
								onCreate === undefined ? undefined : () => choose(onCreate)
							}
							reservedLast
						/>
					</ProjectsBoundary>
				</PopoverContent>
			</Popover>
		</Field>
	);
}
