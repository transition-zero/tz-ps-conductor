import { CaretUpDownIcon, PlusIcon } from "@phosphor-icons/react";
import { useSuspenseQueries, useSuspenseQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { ProjectsBoundary } from "#/features/explorer/projects-boundary";
import { NewProjectDialog } from "#/features/projects/new-project-dialog";
import {
	FIRST_PROJECTS_PAGE,
	laterProjectPages,
} from "#/features/projects/project-pages";
import {
	isReservedProject,
	projectLabel,
	RESERVED_PROJECT,
} from "#/features/projects/reserved-project";
import { CRUMB_TRIGGER } from "#/features/shell/crumb-trigger";
import { getListProjectsSuspenseQueryOptions } from "#/sdk/generated/projects/projects";
import { Button } from "#/ui/components/button";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandSeparator,
} from "#/ui/components/command";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/ui/components/popover";
import { Skeleton } from "#/ui/components/skeleton";

export function ProjectPicker({
	current,
	label,
}: {
	current: string;
	label?: ReactNode;
}) {
	const [open, setOpen] = useState(false);
	const [creating, setCreating] = useState(false);
	const navigate = useNavigate();

	const pick = (project: string) => {
		setOpen(false);
		void navigate({ to: "/projects/$project", params: { project } });
	};

	const create = () => {
		setOpen(false);
		setCreating(true);
	};

	return (
		<>
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverTrigger
					render={
						<Button
							variant="ghost"
							size={label === undefined ? "icon-xs" : "sm"}
							aria-label={label === undefined ? "Switch project" : undefined}
							aria-current={label === undefined ? undefined : "page"}
							className={label === undefined ? undefined : CRUMB_TRIGGER}
						/>
					}
				>
					{label}
					<CaretUpDownIcon />
				</PopoverTrigger>
				<PopoverContent align="start" className="w-64 p-0">
					<ProjectsBoundary fallback={<Skeleton className="m-2 h-8" />}>
						<ProjectPickerList
							current={current}
							onPick={pick}
							onCreate={create}
						/>
					</ProjectsBoundary>
				</PopoverContent>
			</Popover>
			<NewProjectDialog open={creating} onOpenChange={setCreating} />
		</>
	);
}

interface ProjectPickerListProps {
	current: string;
	currentNote?: string;
	onPick: (project: string) => void;
	onCreate?: () => void;
}

export function ProjectPickerList({
	current,
	currentNote = "current",
	onPick,
	onCreate,
}: ProjectPickerListProps) {
	const { data: first } = useSuspenseQuery(
		getListProjectsSuspenseQueryOptions(FIRST_PROJECTS_PAGE),
	);
	const projects = useSuspenseQueries(laterProjectPages(first));
	const names = [
		RESERVED_PROJECT,
		...projects
			.map((project) => project.name)
			.filter((name) => !isReservedProject(name)),
	];

	return (
		<Command label="Filter projects">
			<CommandInput placeholder="Filter projects" />
			<CommandList>
				<CommandEmpty>No projects match.</CommandEmpty>
				<CommandGroup>
					{names.map((name) => (
						<CommandItem
							key={name}
							value={name}
							keywords={[projectLabel(name)]}
							data-checked={name === current}
							onSelect={() => onPick(name)}
						>
							{projectLabel(name)}
							{name === current && (
								<>
									{" "}
									<span className="sr-only">({currentNote})</span>
								</>
							)}
						</CommandItem>
					))}
				</CommandGroup>
				{onCreate !== undefined && (
					<>
						<CommandSeparator />
						<CommandGroup>
							<CommandItem
								value="/new"
								keywords={["New project"]}
								onSelect={onCreate}
							>
								<PlusIcon />
								New project
							</CommandItem>
						</CommandGroup>
					</>
				)}
			</CommandList>
		</Command>
	);
}
