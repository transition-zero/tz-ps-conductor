import { useLingui } from "@lingui/react/macro";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import type { NetworkSummary } from "@tz-ps-conductor/sdk/generated/model/networkSummary";
import type { Project } from "@tz-ps-conductor/sdk/generated/model/project";
import {
	getGetProjectQueryKey,
	getListProjectsQueryKey,
	useUpdateProject,
} from "@tz-ps-conductor/sdk/generated/projects/projects";
import { type ReactNode, useId, useState } from "react";
import { LastSolve } from "@/features/networks/last-solve";
import {
	isLastSolveOnTheVersion,
	readLastSolve,
} from "@/features/networks/utils";
import { track } from "@/features/product-tips/track";
import { ProjectMenu } from "@/features/projects/project-menu";
import { useRenameProject } from "@/features/projects/use-rename-project";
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
import {
	Editable,
	EditableInput,
	EditablePreview,
	EditableTextarea,
} from "@/ui/editable";
import { FieldError } from "@/ui/field";
import {
	CalendarPlusIcon,
	ClockIcon,
	CustomNetwork,
	InfoIcon,
	ListChecksIcon,
	XIcon,
} from "@/ui/icons";
import { ScrollArea } from "@/ui/scroll-area";

export function ProjectDetails({
	project,
	lastUpdated,
	onRename,
	onDeleted,
	onFollow,
}: {
	project: Project;
	lastUpdated: NetworkSummary | null | undefined;
	onRename: () => void;
	onDeleted: () => Promise<void>;
	onFollow?: (name: string) => void;
}) {
	const { t, i18n } = useLingui();
	const relative = useRelativeTime();
	const [open, setOpen] = useState(false);
	const [renaming, setRenaming] = useState(false);
	const [saving, setSaving] = useState(false);
	const neverSolved =
		lastUpdated === null ||
		(lastUpdated !== undefined && readLastSolve(lastUpdated) === "not_run");

	return (
		<Drawer
			open={open || saving}
			onOpenChange={(next, { reason, event }) => {
				if (reason === "escape-key" && event.defaultPrevented) return;
				if (next && !open)
					track("preview_opened", { what: "project_details", from: "button" });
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
			<DrawerContent finalFocus={!renaming} className="w-120">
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
							<Button variant="ghost" size="icon-sm" aria-label={t`Close`} />
						}
					>
						<XIcon />
					</DrawerClose>
				</DrawerHeader>
				<ScrollArea className="min-h-0 flex-1">
					<div className="p-3">
						<div className="px-3 pt-2 pb-1">
							<ProjectName
								name={project.name}
								onSaving={setSaving}
								onRefused={() => setOpen(true)}
								onFollow={onFollow}
							/>
							<ProjectDescription
								project={project}
								onSaving={setSaving}
								onRefused={() => setOpen(true)}
							/>
						</div>
						<dl className="mx-1 mt-3 flex flex-col gap-0.5 rounded-xl bg-background p-1">
							<Fact
								icon={<CustomNetwork className="size-4.5" />}
								label={t`Networks`}
							>
								{i18n.number(project.network_count)}
							</Fact>
							<Fact
								icon={<ClockIcon className="size-4.5" />}
								label={t`Last updated`}
							>
								{relative(project.last_updated_at)}
							</Fact>
							<Fact
								icon={<CalendarPlusIcon className="size-4.5" />}
								label={t`Created`}
							>
								{i18n.date(project.created_at, { dateStyle: "medium" })}
							</Fact>
							<Fact
								icon={
									<ListChecksIcon className="size-4.25" strokeWidth={1.95} />
								}
								label={t`Last solve`}
							>
								{neverSolved ? (
									<span className="inline-flex items-center gap-2">
										<span
											aria-hidden
											className="size-2 shrink-0 rounded-full border border-dashed border-foreground-faint"
										/>
										{t`Not run`}
									</span>
								) : (
									lastUpdated && (
										<>
											<LastSolve network={lastUpdated} />
											{isLastSolveOnTheVersion(lastUpdated) &&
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
			track("project_described");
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
			className="-mx-2 mt-1 leading-normal text-muted-foreground data-empty:text-foreground-faint"
		>
			<EditablePreview className="w-full py-0.5 wrap-anywhere" />
			<EditableTextarea
				aria-invalid={refusal !== undefined}
				aria-describedby={refusal ? refusalId : undefined}
				onChange={() => setRefusal(undefined)}
				className="min-h-13.5 py-0.5 text-foreground"
			/>
			<FieldError id={refusalId} className="px-2 wrap-anywhere">
				{refusal}
			</FieldError>
		</Editable>
	);
}

function ProjectName({
	name,
	onSaving,
	onRefused,
	onFollow,
}: {
	name: string;
	onSaving: (saving: boolean) => void;
	onRefused: () => void;
	onFollow?: (name: string) => void;
}) {
	const { t } = useLingui();
	const renameProject = useRenameProject();
	const router = useRouter();
	const [refusal, setRefusal] = useState<string>();
	const refusalId = useId();

	const rename = async (to: string) => {
		setRefusal(undefined);
		onSaving(true);
		let refused: string | undefined;
		try {
			refused = await renameProject(name, to, onFollow);
		} catch (error) {
			const page = router.state.matches.find(
				(match) => match.routeId === "/_shell/projects/$project/",
			);
			if (page?.params.project !== name) return;
			onRefused();
			setRefusal(
				problemOf(error)?.detail ?? t`Could not rename the project. Try again.`,
			);
			throw error;
		} finally {
			onSaving(false);
		}
		if (refused !== undefined) {
			onRefused();
			setRefusal(refused);
			throw new Error(refused);
		}
	};

	return (
		<Editable
			value={name}
			onSubmit={rename}
			onCancel={() => setRefusal(undefined)}
			aria-label={t`Project name`}
			className="-mx-2 w-fit max-w-full"
		>
			<div className="text-lg font-semibold">
				<EditablePreview className="wrap-anywhere" />
				<EditableInput
					className="w-full"
					aria-invalid={refusal !== undefined}
					aria-describedby={refusal ? refusalId : undefined}
					onChange={() => setRefusal(undefined)}
				/>
			</div>
			<FieldError id={refusalId} className="px-2 wrap-anywhere">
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
		<div className="flex items-center gap-3.5 rounded-lg px-2 py-1.25">
			<dt className="flex shrink-0 items-center gap-3.5 text-foreground">
				<span className="flex size-6 shrink-0 items-center justify-center">
					{icon}
				</span>
				{label}
			</dt>
			<dd className="ms-auto min-w-0 truncate text-end text-foreground-secondary">
				{children}
			</dd>
		</div>
	);
}
