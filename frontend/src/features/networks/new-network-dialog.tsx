import {
	CaretUpDownIcon,
	PlusIcon,
	SpinnerIcon,
	UploadSimpleIcon,
} from "@phosphor-icons/react";
import { useStore } from "@tanstack/react-form";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type RefObject, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { toast } from "sonner";
import { ProjectsBoundary } from "#/features/explorer/projects-boundary";
import { useAppForm } from "#/features/forms/app-form";
import { FieldControl, MessageInput } from "#/features/forms/field-message";
import {
	nameRefusal,
	nextNewName,
	projectNameProblem,
} from "#/features/forms/names";
import { mapProblem } from "#/features/forms/problem";
import { shownError, useRefusal } from "#/features/forms/refusal";
import {
	allProjectNames,
	FIRST_PROJECTS_PAGE,
} from "#/features/projects/project-pages";
import { removeQueriesUnder } from "#/features/projects/remove-queries-under";
import {
	isReservedProject,
	projectLabel,
} from "#/features/projects/reserved-project";
import { ProjectPickerList } from "#/features/shell/project-picker";
import { useImportNetwork } from "#/sdk/generated/imports/imports";
import type { Network } from "#/sdk/generated/model/network";
import type { NetworkImport } from "#/sdk/generated/model/networkImport";
import type { Project } from "#/sdk/generated/model/project";
import {
	getGetNetworkQueryKey,
	getListNetworksQueryKey,
	getListNetworksQueryOptions,
	useCreateNetwork,
	useUpdateNetwork,
} from "#/sdk/generated/networks/networks";
import {
	getListProjectsQueryKey,
	getListProjectsQueryOptions,
	useCreateProject,
} from "#/sdk/generated/projects/projects";
import { getListFrameworksQueryOptions } from "#/sdk/generated/registry/registry";
import { getListRunsQueryKey } from "#/sdk/generated/runs/runs";
import { Alert, AlertDescription, AlertTitle } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import {
	Field,
	FieldError,
	FieldGroup,
	FieldLabel,
} from "#/ui/components/field";
import { FileDropZone } from "#/ui/components/file-drop-zone";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/ui/components/popover";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import { Skeleton } from "#/ui/components/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "#/ui/components/tabs";
import { Textarea } from "#/ui/components/textarea";
import { type FileDrop, useFileDrop } from "#/ui/hooks/use-file-drop";
import {
	chooseFolderToImport,
	openImportNetworks,
} from "./import-networks-opener";
import { type ImportToast, importToast } from "./import-toasts";
import { moveDrafts } from "./move-drafts";
import {
	fileProblem,
	freshNetworkNames,
	importFailureWords,
	lostImportWords,
	preselectFramework,
	settleImport,
	stemName,
} from "./network-import";
import {
	defaultTimeAxis,
	TimeAxisFields,
	timeAxisTimesteps,
} from "./time-axis-fields";

type NetworkField =
	| "projectName"
	| "name"
	| "framework"
	| "description"
	| "timesteps"
	| "file";

const FIELDS: readonly NetworkField[] = [
	"name",
	"framework",
	"description",
	"timesteps",
];
const IMPORT_FIELDS: readonly NetworkField[] = [
	"name",
	"framework",
	"description",
	"file",
];

export type NewNetworkMode = "empty" | "load";

function frameworkProblem(framework: string): string | undefined {
	return framework === "" ? "Choose a framework" : undefined;
}

interface NewNetworkDialogProps {
	// Without one, the Project field starts on a new project.
	project?: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	// Opens on "Load a network" with this file loaded.
	file?: File;
	mode?: NewNetworkMode;
	// Renames this network instead: the name alone, starting from its own.
	renaming?: string;
}

export function NewNetworkDialog({
	project,
	open,
	onOpenChange,
	file,
	mode,
	renaming,
}: NewNetworkDialogProps) {
	const [submitting, setSubmitting] = useState(false);
	const receive = useRef<((drop: FileDrop) => void) | undefined>(undefined);
	const drop = useFileDrop((dropped) => receive.current?.(dropped));
	const { reset } = drop;

	useEffect(() => {
		if (!open) {
			reset();
		}
	}, [open, reset]);

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next || !submitting) {
					onOpenChange(next);
				}
			}}
		>
			<DialogContent className="sm:max-w-lg" {...drop.targetProps}>
				{open && (
					<NewNetworkForm
						project={project}
						renaming={renaming}
						file={file}
						mode={mode ?? (file === undefined ? "empty" : "load")}
						over={drop.over}
						receive={receive}
						onSubmittingChange={setSubmitting}
						onDone={() => onOpenChange(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

export function NewNetworkButton({
	project,
	variant,
}: {
	project?: string;
	variant?: "outline";
}) {
	const [open, setOpen] = useState(false);

	return (
		<>
			<Button size="lg" variant={variant} onClick={() => setOpen(true)}>
				<PlusIcon />
				New network
			</Button>
			<NewNetworkDialog project={project} open={open} onOpenChange={setOpen} />
		</>
	);
}

export function ImportNetworkButton({ project }: { project?: string }) {
	const [open, setOpen] = useState(false);

	return (
		<>
			<Button size="lg" variant="outline" onClick={() => setOpen(true)}>
				<UploadSimpleIcon />
				Import network
			</Button>
			<NewNetworkDialog
				project={project}
				mode="load"
				open={open}
				onOpenChange={setOpen}
			/>
		</>
	);
}

function NewNetworkForm({
	project: startIn,
	renaming,
	file: loaded,
	mode: startOn,
	over,
	receive,
	onSubmittingChange,
	onDone,
}: {
	project: string | undefined;
	renaming: string | undefined;
	file: File | undefined;
	mode: NewNetworkMode;
	over: boolean;
	receive: RefObject<((drop: FileDrop) => void) | undefined>;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const createProject = useCreateProject();
	const createNetwork = useCreateNetwork();
	const updateNetwork = useUpdateNetwork();
	const importNetwork = useImportNetwork();
	const { refusal, reset, refuse, show, clear } = useRefusal<NetworkField>();
	const [importing, setImporting] = useState<string | undefined>(undefined);
	const [failed, setFailed] = useState<NetworkImport | undefined>(undefined);
	const [creatingProject, setCreatingProject] = useState(false);
	const creatingProjectNow = useRef(false);
	// An import outlives the dialog: once it is closed, a toast follows it instead.
	const open = useRef(true);
	const inFlight = useRef<ImportToast | undefined>(undefined);
	useEffect(() => {
		open.current = true;
		return () => {
			open.current = false;
			inFlight.current?.importing();
		};
	}, []);

	// Undefined while the field holds New project.
	const [project, setProject] = useState(startIn);
	const listed = useQuery(
		getListNetworksQueryOptions(project ?? "", {
			query: { enabled: project !== undefined },
		}),
	);
	const names = (
		listed.data?.items.map((network) => network.name) ?? []
	).filter((name) => name !== renaming);
	const [defaultName] = useState(
		() => renaming ?? nextNewName("New network", names),
	);

	const rename = async (project: string, from: string, name: string) => {
		let renamed: Network;
		try {
			renamed = await updateNetwork.mutateAsync({
				project,
				name: from,
				data: { name },
			});
		} catch (error) {
			refuse(error, FIELDS);
			return;
		}
		// The old name's queries go only after leaving: the still-mounted page would
		// refetch them and throw to the not-found state.
		queryClient.setQueryData(
			getGetNetworkQueryKey(project, renamed.name),
			renamed,
		);
		await Promise.all([
			queryClient.invalidateQueries({
				queryKey: getListNetworksQueryKey(project),
			}),
			queryClient.invalidateQueries({ queryKey: getListRunsQueryKey() }),
			moveDrafts(queryClient, project, from, renamed),
		]);
		onDone();
		await navigate({
			to: "/projects/$project/networks/$name",
			params: { project, name: renamed.name },
			replace: true,
		});
		removeQueriesUnder(queryClient, getGetNetworkQueryKey(project, from)[0]);
		toast.success(`Renamed ${from} to ${renamed.name}.`);
	};

	const firstProjects = useQuery(
		getListProjectsQueryOptions(FIRST_PROJECTS_PAGE),
	);
	const projectNames = useQueries(allProjectNames(firstProjects.data));
	const projectSuggestion = nextNewName("New project", projectNames);

	const installed = useQuery(getListFrameworksQueryOptions());
	const frameworks =
		installed.data?.items.map((framework) => framework.name) ?? [];
	const preselected = preselectFramework(frameworks);

	const chooseProject = (next: string | undefined) => {
		clear("projectName");
		setProject(next);
	};

	const createChosenProject = async (): Promise<string | undefined> => {
		if (project !== undefined) {
			return project;
		}
		let created: Project;
		try {
			created = await createProject.mutateAsync({
				data: { name: form.state.values.projectName.trim() },
			});
		} catch (error) {
			const { fields, form: whole } = mapProblem(error, ["name"]);
			show({ fields: { projectName: fields.name }, form: whole });
			return undefined;
		}
		// Kept if the network step fails, so a retry adds to it, not a second project.
		setProject(created.name);
		await queryClient.invalidateQueries({
			queryKey: getListProjectsQueryKey(),
		});
		toast.success(`Created ${created.name}.`);
		return created.name;
	};

	const openImported = (imported: NetworkImport) =>
		navigate({
			to: "/projects/$project/networks/$name",
			params: { project: imported.project, name: imported.name },
			state: (previous) => ({ ...previous, imported }),
		});

	const landImport = async (
		project: string,
		imported: NetworkImport,
		shown: ImportToast,
	) => {
		if (!open.current) {
			await shown.land(imported);
			return;
		}
		if (imported.status === "succeeded") {
			await queryClient.invalidateQueries({
				queryKey: getListNetworksQueryKey(project),
			});
			if (!open.current) {
				await shown.land(imported);
				return;
			}
			inFlight.current = undefined;
			onDone();
			await openImported(imported);
			return;
		}
		if (imported.failure_reason !== "network-exists") {
			setFailed(imported);
			return;
		}
		const names = await freshNetworkNames(queryClient, project).catch(
			() => undefined,
		);
		if (!open.current) {
			await shown.land(imported);
			return;
		}
		if (names === undefined) {
			setFailed(imported);
			return;
		}
		const free = nextNewName(imported.name, names);
		form.setFieldValue("name", free);
		show({
			fields: {
				name: `${imported.name} was taken while the import waited. ${free} is free.`,
			},
		});
	};

	const submitImport = async (value: {
		name: string;
		framework: string;
		description: string;
		file: File | undefined;
	}) => {
		const file = value.file as File;
		const description = value.description.trim();
		let accepted: NetworkImport;
		let project: string;
		onSubmittingChange(true);
		try {
			const chosen = await createChosenProject();
			if (chosen === undefined) {
				return;
			}
			project = chosen;
			accepted = await importNetwork.mutateAsync({
				project,
				data: { file },
				params: {
					name: value.name.trim(),
					framework: value.framework,
					...(description !== "" ? { description } : {}),
				},
			});
		} catch (error) {
			refuse(error, IMPORT_FIELDS);
			return;
		} finally {
			onSubmittingChange(false);
		}
		const shown = importToast(
			{
				project,
				file,
				name: value.name.trim(),
				framework: value.framework,
				...(description !== "" ? { description } : {}),
			},
			{ queryClient, openNetwork: (imported) => void openImported(imported) },
		);
		inFlight.current = shown;
		setImporting(accepted.file_name);
		try {
			await landImport(project, await settleImport(accepted), shown);
		} catch (error) {
			if (open.current) {
				show({ fields: {}, form: lostImportWords(error) });
			} else {
				shown.lost(error);
			}
		} finally {
			inFlight.current = undefined;
			setImporting(undefined);
		}
	};

	const form = useAppForm({
		defaultValues: {
			mode: startOn,
			name: defaultName,
			framework: preselected ?? "",
			description: "",
			timeAxis: defaultTimeAxis("none"),
			file: loaded,
			projectName: projectSuggestion,
		},
		onSubmit: async ({ value }) => {
			reset();
			setFailed(undefined);
			if (renaming !== undefined && project !== undefined) {
				const name = value.name.trim();
				onSubmittingChange(true);
				try {
					if (name === renaming) {
						onDone();
					} else {
						await rename(project, renaming, name);
					}
				} finally {
					onSubmittingChange(false);
				}
				return;
			}
			if (value.mode === "load") {
				await submitImport(value);
				return;
			}
			const timesteps = timeAxisTimesteps(value.timeAxis);
			const description = value.description.trim();
			onSubmittingChange(true);
			try {
				const project = await createChosenProject();
				if (project === undefined) {
					return;
				}
				let created: Network;
				try {
					created = await createNetwork.mutateAsync({
						project,
						data: {
							name: value.name.trim(),
							framework: value.framework,
							...(description !== "" ? { description } : {}),
							...(timesteps !== undefined ? { timesteps } : {}),
						},
					});
				} catch (error) {
					refuse(error, FIELDS);
					return;
				}
				await queryClient.invalidateQueries({
					queryKey: getListNetworksQueryKey(project),
				});
				toast.success(`Created ${created.name}.`);
				onDone();
				await navigate({
					to: "/projects/$project/networks/$name",
					params: { project, name: created.name },
				});
			} finally {
				onSubmittingChange(false);
			}
		},
	});

	const mode = useStore(form.store, (state) => state.values.mode);
	const file = useStore(form.store, (state) => state.values.file);
	const submitting =
		useStore(form.store, (state) => state.isSubmitting) || creatingProject;
	const suggestion =
		mode === "load" && file !== undefined && fileProblem(file) === undefined
			? stemName(file, names)
			: nextNewName("New network", names);

	const switchMode = (next: NewNetworkMode) => {
		reset();
		setFailed(undefined);
		form.setFieldValue("mode", next);
	};

	const toFolderImport = async (start: (project: string) => void) => {
		if (project !== undefined) {
			onDone();
			start(project);
			return;
		}
		if (creatingProjectNow.current) {
			return;
		}
		creatingProjectNow.current = true;
		setCreatingProject(true);
		onSubmittingChange(true);
		try {
			const problems = await form.validateField("projectName", "submit");
			if (problems.length > 0) {
				form.setFieldMeta("projectName", (meta) => ({
					...meta,
					isTouched: true,
				}));
				return;
			}
			const chosen = await createChosenProject();
			if (chosen !== undefined) {
				onDone();
				start(chosen);
			}
		} finally {
			creatingProjectNow.current = false;
			setCreatingProject(false);
			onSubmittingChange(false);
		}
	};

	const takeDrop = ({ files, entries }: FileDrop) => {
		const [dropped] = files;
		if (renaming !== undefined || submitting || dropped === undefined) {
			return;
		}
		if (files.length > 1 || entries.some((entry) => entry.isDirectory)) {
			void toFolderImport((chosen) =>
				openImportNetworks(chosen, { kind: "dropped", entries }),
			);
			return;
		}
		if (form.state.values.mode !== "load") {
			// The file field mounts with the tab, and only a mounted field validates.
			flushSync(() => switchMode("load"));
		}
		clear("file");
		form.setFieldValue("file", dropped);
	};

	useEffect(() => {
		receive.current = takeDrop;
		return () => {
			receive.current = undefined;
		};
	});

	useEffect(() => {
		if (renaming === undefined && !form.getFieldMeta("name")?.isDirty) {
			form.setFieldValue("name", suggestion, { dontUpdateMeta: true });
		}
	}, [form, suggestion, renaming]);

	useEffect(() => {
		if (preselected !== undefined && !form.getFieldMeta("framework")?.isDirty) {
			form.setFieldValue("framework", preselected, { dontUpdateMeta: true });
		}
	}, [form, preselected]);

	useEffect(() => {
		if (!form.getFieldMeta("projectName")?.isDirty) {
			form.setFieldValue("projectName", projectSuggestion, {
				dontUpdateMeta: true,
			});
		}
	}, [form, projectSuggestion]);

	const nameField = (
		<form.Field
			name="name"
			validators={{
				onChange: ({ value }) => nameRefusal(value, names, "network"),
			}}
		>
			{(field) => {
				const message = shownError(refusal.fields.name, field.state.meta);
				return (
					<Field data-invalid={message !== undefined}>
						<FieldLabel htmlFor="new-network-name">Name</FieldLabel>
						<MessageInput
							id="new-network-name"
							value={field.state.value}
							onBlur={field.handleBlur}
							onChange={(event) => {
								clear("name");
								field.handleChange(event.target.value);
							}}
							error={message}
						/>
					</Field>
				);
			}}
		</form.Field>
	);

	if (renaming !== undefined) {
		return (
			<form
				noValidate
				onSubmit={(event) => {
					event.preventDefault();
					void form.handleSubmit();
				}}
				className="grid gap-4"
			>
				<DialogHeader>
					<DialogTitle>Rename network</DialogTitle>
				</DialogHeader>
				{refusal.form !== undefined && <FieldError>{refusal.form}</FieldError>}
				<FieldGroup>{nameField}</FieldGroup>
				<DialogFooter>
					<Button
						type="button"
						variant="outline"
						disabled={submitting}
						onClick={onDone}
					>
						Cancel
					</Button>
					<Button type="submit" disabled={submitting}>
						{submitting ? "Renaming…" : "Rename"}
					</Button>
				</DialogFooter>
			</form>
		);
	}

	const loading = mode === "load";

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			className="grid gap-4"
		>
			<DialogHeader>
				<DialogTitle>New network</DialogTitle>
			</DialogHeader>
			<div className="grid grid-cols-2 gap-4">
				<ProjectField
					project={project}
					disabled={submitting}
					onChange={chooseProject}
				/>
				{project === undefined && (
					<form.Field
						name="projectName"
						validators={{
							onChange: ({ value }) =>
								nameRefusal(value, projectNames, "project", projectNameProblem),
						}}
					>
						{(field) => {
							const message = shownError(
								refusal.fields.projectName,
								field.state.meta,
							);
							return (
								<Field data-invalid={message !== undefined}>
									<FieldLabel htmlFor="new-network-project-name">
										Project name
									</FieldLabel>
									<MessageInput
										id="new-network-project-name"
										value={field.state.value}
										onBlur={field.handleBlur}
										onChange={(event) => {
											clear("projectName");
											field.handleChange(event.target.value);
										}}
										error={message}
									/>
								</Field>
							);
						}}
					</form.Field>
				)}
			</div>
			<Tabs className="gap-4" value={mode} onValueChange={switchMode}>
				<form.Subscribe selector={(state) => state.isSubmitting}>
					{(formSubmitting) => (
						<TabsList className="w-full">
							<TabsTrigger
								value="empty"
								disabled={formSubmitting || creatingProject}
							>
								New empty network
							</TabsTrigger>
							<TabsTrigger
								value="load"
								disabled={formSubmitting || creatingProject}
							>
								Load a network
							</TabsTrigger>
						</TabsList>
					)}
				</form.Subscribe>
				{refusal.form !== undefined && <FieldError>{refusal.form}</FieldError>}
				{failed !== undefined && (
					<Alert variant="destructive">
						<AlertTitle>Could not import {failed.file_name}</AlertTitle>
						<AlertDescription>
							<p>{importFailureWords(failed)}</p>
							{failed.error != null && (
								<p className="break-words font-mono text-muted-foreground text-xs">
									{failed.error}
								</p>
							)}
						</AlertDescription>
					</Alert>
				)}
				<TabsContent value={mode} className="pb-2">
					<FieldGroup>
						<div className="grid grid-cols-2 gap-4">
							{nameField}
							<form.Field
								name="framework"
								validators={{
									onChange: ({ value }) => frameworkProblem(value),
								}}
							>
								{(field) => {
									const message = shownError(
										refusal.fields.framework,
										field.state.meta,
									);
									return (
										<Field data-invalid={message !== undefined}>
											<FieldLabel htmlFor="new-network-framework">
												Framework
											</FieldLabel>
											<Select
												value={
													field.state.value === "" ? null : field.state.value
												}
												onValueChange={(next) => {
													clear("framework");
													field.handleChange(next ?? "");
												}}
											>
												<FieldControl error={message}>
													<SelectTrigger
														id="new-network-framework"
														className="w-full"
														onBlur={field.handleBlur}
													>
														<SelectValue placeholder="Select a framework" />
													</SelectTrigger>
												</FieldControl>
												<SelectContent>
													{frameworks.map((framework) => (
														<SelectItem key={framework} value={framework}>
															{framework}
														</SelectItem>
													))}
												</SelectContent>
											</Select>
										</Field>
									);
								}}
							</form.Field>
						</div>
						<form.Field name="description">
							{(field) => (
								<Field data-invalid={refusal.fields.description !== undefined}>
									<FieldLabel htmlFor="new-network-description">
										Description
									</FieldLabel>
									<FieldControl
										error={refusal.fields.description}
										place="top-end"
									>
										<Textarea
											id="new-network-description"
											rows={2}
											value={field.state.value}
											onChange={(event) => {
												clear("description");
												field.handleChange(event.target.value);
											}}
										/>
									</FieldControl>
								</Field>
							)}
						</form.Field>
						{loading ? (
							<form.Field
								name="file"
								validators={{
									onChange: ({ value }) => fileProblem(value),
								}}
							>
								{(field) => {
									const message = shownError(
										refusal.fields.file,
										field.state.meta,
									);
									return (
										<Field data-invalid={message !== undefined}>
											<FieldLabel
												id="new-network-file-label"
												htmlFor="new-network-file"
											>
												Network file
											</FieldLabel>
											<FieldControl error={message} place="top-end">
												<FileDropZone
													id="new-network-file"
													accept={[".nc"]}
													buttonLabelledBy="new-network-file-label"
													file={field.state.value}
													over={over}
													disabled={submitting}
													labels={{
														prompt:
															"Drop a NetCDF (.nc) file of up to 1 GiB here, or",
														overHint: "Drop anywhere on this dialog.",
													}}
													onBlur={field.handleBlur}
													onFiles={(files) => {
														clear("file");
														field.handleChange(files[0]);
													}}
													onFolder={() =>
														void toFolderImport(chooseFolderToImport)
													}
												/>
											</FieldControl>
										</Field>
									);
								}}
							</form.Field>
						) : (
							<TimeAxisFields
								form={form}
								fields="timeAxis"
								idPrefix="new-network"
								offerNone
								refusal={refusal.fields.timesteps}
								onEdit={() => clear("timesteps")}
							/>
						)}
					</FieldGroup>
				</TabsContent>
			</Tabs>
			{importing !== undefined && (
				<p className="text-muted-foreground text-sm">
					Importing {importing}. The import carries on if you close this dialog.
				</p>
			)}
			<form.Subscribe selector={(state) => state.isSubmitting}>
				{(formSubmitting) => {
					const submitting = formSubmitting || creatingProject;
					return (
						<DialogFooter>
							<Button
								type="button"
								variant="outline"
								disabled={submitting && importing === undefined}
								onClick={onDone}
							>
								{importing === undefined ? "Cancel" : "Continue in background"}
							</Button>
							<Button type="submit" disabled={submitting}>
								{!submitting ? (
									loading ? (
										"Import network"
									) : (
										"Create network"
									)
								) : loading ? (
									<>
										<SpinnerIcon className="animate-spin" />
										Importing…
									</>
								) : (
									"Creating…"
								)}
							</Button>
						</DialogFooter>
					);
				}}
			</form.Subscribe>
		</form>
	);
}

function ProjectField({
	project,
	disabled,
	onChange,
}: {
	project: string | undefined;
	disabled: boolean;
	onChange: (project: string | undefined) => void;
}) {
	const [open, setOpen] = useState(false);
	const choose = (next: string | undefined) => {
		setOpen(false);
		onChange(next);
	};

	return (
		<Field>
			<FieldLabel htmlFor="new-network-project">Project</FieldLabel>
			<Popover open={open} onOpenChange={setOpen}>
				<FieldControl
					warning={
						project !== undefined && isReservedProject(project)
							? "The network will not be in a project."
							: undefined
					}
				>
					<PopoverTrigger
						id="new-network-project"
						disabled={disabled}
						render={
							<Button
								variant="outline"
								className="w-full justify-between font-normal"
							/>
						}
					>
						<span className="truncate">
							{project === undefined ? "New project" : projectLabel(project)}
						</span>
						<CaretUpDownIcon className="text-muted-foreground" />
					</PopoverTrigger>
				</FieldControl>
				<PopoverContent align="start" aria-label="Project" className="w-64 p-0">
					<ProjectsBoundary fallback={<Skeleton className="m-2 h-8" />}>
						<ProjectPickerList
							current={project ?? ""}
							onPick={choose}
							onCreate={() => choose(undefined)}
							reservedLast
						/>
					</ProjectsBoundary>
				</PopoverContent>
			</Popover>
		</Field>
	);
}
