import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import {
	getGetProjectQueryKey,
	getListProjectsQueryKey,
	useUpdateProject,
} from "@tz-ps-conductor/sdk/generated/projects/projects";
import { type ReactNode, useId, useState } from "react";
import { LastSolve } from "@/features/networks/last-solve";
import { ProjectMenu } from "@/features/projects/project-menu";
import { problemOf } from "@/lib/errors";
import { useRelativeTime } from "@/lib/relative-time";
import { Button } from "@/ui/button";
import {
	Drawer,
	DrawerClose,
	DrawerContent,
	DrawerHeader,
	DrawerTitle,
	DrawerTrigger,
} from "@/ui/drawer";
import { Editable, EditablePreview, EditableTextarea } from "@/ui/editable";
import { FieldError } from "@/ui/field";
import {
	CalendarPlusIcon,
	ClockIcon,
	InfoIcon,
	ListChecksIcon,
	WaypointsIcon,
	XIcon,
} from "@/ui/icons";
import { ScrollArea } from "@/ui/scroll-area";

export function ProjectDetails({
	project,
	lastUpdated,
	onRename,
	onDeleted,
}: {
	project: Project;
	lastUpdated: NetworkSummary | null | undefined;
	onRename: () => void;
	onDeleted: () => Promise<void>;
}) {
	const { t, i18n } = useLingui();
	const relative = useRelativeTime();
	const [open, setOpen] = useState(false);
	const [renaming, setRenaming] = useState(false);
	const [saving, setSaving] = useState(false);

	return (
		<Drawer
			open={open || saving}
			onOpenChange={(next, { reason, event }) => {
				if (reason === "escape-key" && event.defaultPrevented) return;
				setOpen(next);
			}}
			swipeDirection="right"
			onOpenChangeComplete={(opened) => {
				if (opened || !renaming) return;
				setRenaming(false);
				onRename();
			}}
		>
			<DrawerTrigger
				render={
					<Button variant="ghost" size="icon" aria-label={t`Project details`} />
				}
			>
				<InfoIcon />
			</DrawerTrigger>
			<DrawerContent finalFocus={!renaming}>
				<DrawerHeader>
					<DrawerTitle>{t`Project details`}</DrawerTitle>
					<ProjectMenu
						project={project}
						onRename={() => {
							setRenaming(true);
							setOpen(false);
						}}
						onDeleted={onDeleted}
					/>
					<DrawerClose
						render={
							<Button variant="ghost" size="icon" aria-label={t`Close`} />
						}
					>
						<XIcon />
					</DrawerClose>
				</DrawerHeader>
				<ScrollArea className="min-h-0 flex-1">
					<div className="px-4 py-5">
						<p className="px-1.5 text-lg font-semibold wrap-anywhere">
							{project.name}
						</p>
						<ProjectDescription
							project={project}
							onSaving={setSaving}
							onRefused={() => setOpen(true)}
						/>
						<dl className="mt-3.5 rounded-xl bg-background py-1">
							<Fact icon={<WaypointsIcon />} label={t`Networks`}>
								{i18n.number(project.network_count)}
							</Fact>
							<Fact icon={<ClockIcon />} label={t`Last updated`}>
								{relative(project.last_updated_at)}
							</Fact>
							<Fact icon={<CalendarPlusIcon />} label={t`Created`}>
								{i18n.date(project.created_at, { dateStyle: "medium" })}
							</Fact>
							<Fact icon={<ListChecksIcon />} label={t`Last solve`}>
								{lastUpdated === null ? (
									<span className="text-foreground-faint">{t`Not run`}</span>
								) : (
									lastUpdated && (
										<>
											<LastSolve network={lastUpdated} />
											{lastUpdated.status !== "not_run" &&
												t({
													context: "Last solve, after its status",
													message: ` · ${relative(lastUpdated.updated_at)}`,
												})}
										</>
									)
								)}
							</Fact>
						</dl>
					</div>
				</ScrollArea>
			</DrawerContent>
		</Drawer>
	);
}

function ProjectDescription({
	project,
	onSaving,
	onRefused,
}: {
	project: Project;
	onSaving: (saving: boolean) => void;
	onRefused: () => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const updateProject = useUpdateProject();
	const [refusal, setRefusal] = useState<string>();
	const refusalId = useId();

	const describe = async (description: string) => {
		setRefusal(undefined);
		const key = getGetProjectQueryKey(project.name);
		const cache = queryClient.getQueryCache();
		const cached = cache.find({ queryKey: key, exact: true });
		onSaving(true);
		try {
			const updated = await updateProject.mutateAsync({
				project: project.name,
				data: { description },
			});
			if (cached && cache.find({ queryKey: key, exact: true }) === cached) {
				const interrupted =
					queryClient.isFetching({ queryKey: key, exact: true }) > 0;
				await queryClient.cancelQueries({ queryKey: key, exact: true });
				queryClient.setQueryData<Project>(
					key,
					(now) =>
						now &&
						(Date.parse(now.last_updated_at) >
						Date.parse(updated.last_updated_at)
							? now
							: {
									...now,
									description: updated.description,
									last_updated_at: updated.last_updated_at,
								}),
				);
				if (interrupted)
					void queryClient.invalidateQueries({ queryKey: key, exact: true });
			}
		} catch (error) {
			onRefused();
			setRefusal(
				problemOf(error)?.detail ??
					t`Could not save the description. Try again.`,
			);
			throw error;
		} finally {
			onSaving(false);
		}
		void queryClient.invalidateQueries({ queryKey: getListProjectsQueryKey() });
	};

	return (
		<Editable
			value={project.description ?? ""}
			onSubmit={describe}
			placeholder={t`Add a description`}
			onCancel={() => setRefusal(undefined)}
			aria-label={t`Description`}
			className="mt-1.5 text-foreground-secondary data-empty:text-foreground-faint"
		>
			<EditablePreview className="w-full px-1.5 py-1 leading-normal wrap-anywhere" />
			<EditableTextarea
				aria-invalid={refusal !== undefined}
				aria-describedby={refusal ? refusalId : undefined}
				onChange={() => setRefusal(undefined)}
				className="min-h-13.5 px-1.5 py-1 leading-normal text-foreground"
			/>
			<FieldError id={refusalId} className="px-1.5 wrap-anywhere">
				{refusal}
			</FieldError>
		</Editable>
	);
}

function Fact({
	icon,
	label,
	children,
}: {
	icon: ReactNode;
	label: string;
	children: ReactNode;
}) {
	return (
		<div className="flex items-center gap-3.5 px-3 py-1.75">
			<dt className="flex items-center gap-3.5 [&_svg]:size-4.5 [&_svg]:text-foreground-secondary">
				{icon}
				{label}
			</dt>
			<dd className="ms-auto text-end text-foreground-secondary">{children}</dd>
		</div>
	);
}
