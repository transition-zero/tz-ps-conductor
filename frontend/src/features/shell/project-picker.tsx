import { PlusIcon } from "@phosphor-icons/react";
import {
	useQuery,
	useSuspenseQueries,
	useSuspenseQuery,
} from "@tanstack/react-query";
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
	reservedNetworksQueryOptions,
	shownProjectNames,
} from "#/features/projects/reserved-project";
import { getListProjectsSuspenseQueryOptions } from "#/sdk/generated/projects/projects";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandList,
	CommandSeparator,
} from "#/ui/components/command";
import { Skeleton } from "#/ui/components/skeleton";
import { CrumbPicker, PickerItem } from "./crumb-picker";

export function ProjectPicker({
	current,
	label,
}: {
	current: string;
	label?: ReactNode;
}) {
	const [creating, setCreating] = useState(false);
	const navigate = useNavigate();

	return (
		<>
			<CrumbPicker label={label} triggerLabel="Switch project">
				<ProjectsBoundary fallback={<Skeleton className="m-2 h-8" />}>
					<ProjectPickerList
						current={current}
						onPick={(project) =>
							void navigate({ to: "/projects/$project", params: { project } })
						}
						onCreate={() => setCreating(true)}
						browsing
					/>
				</ProjectsBoundary>
			</CrumbPicker>
			<NewProjectDialog open={creating} onOpenChange={setCreating} />
		</>
	);
}

interface ProjectPickerListProps {
	current: string;
	currentNote?: string;
	onPick: (project: string) => void;
	onCreate?: () => void;
	// For going to a project rather than choosing where a network goes: <No Project>
	// is then listed by `shownProjectNames`; otherwise it is always listed.
	browsing?: boolean;
	reservedLast?: boolean;
}

export function ProjectPickerList({
	current,
	currentNote,
	onPick,
	onCreate,
	browsing = false,
	reservedLast = false,
}: ProjectPickerListProps) {
	const { data: first } = useSuspenseQuery(
		getListProjectsSuspenseQueryOptions(FIRST_PROJECTS_PAGE),
	);
	const projects = useSuspenseQueries(laterProjectPages(first));
	const { data: unassigned } = useQuery({
		...reservedNetworksQueryOptions(),
		enabled: browsing,
	});
	const listed = projects.map((project) => project.name);
	const shown = browsing
		? shownProjectNames(listed, unassigned, current)
		: [RESERVED_PROJECT, ...listed.filter((name) => !isReservedProject(name))];
	const names = reservedLast
		? [
				...shown.filter((name) => !isReservedProject(name)),
				...shown.filter(isReservedProject),
			]
		: shown;

	return (
		<Command label="Filter projects">
			<CommandInput placeholder="Filter projects" />
			<CommandList>
				<CommandEmpty>No projects match.</CommandEmpty>
				<CommandGroup>
					{names.map((name) => (
						<PickerItem
							key={name}
							value={name}
							keywords={[projectLabel(name)]}
							current={name === current}
							currentNote={currentNote}
							onSelect={() => onPick(name)}
						>
							{projectLabel(name)}
						</PickerItem>
					))}
				</CommandGroup>
				{onCreate !== undefined && (
					<>
						<CommandSeparator />
						<CommandGroup>
							<PickerItem
								value="/new"
								keywords={["New project"]}
								onSelect={onCreate}
							>
								<PlusIcon />
								New project
							</PickerItem>
						</CommandGroup>
					</>
				)}
			</CommandList>
		</Command>
	);
}
