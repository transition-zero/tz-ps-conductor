import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-composer/sdk/client";
import {
	getListAllNetworksQueryKey,
	getListNetworksQueryOptions,
	useCreateNetwork,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import {
	getListProjectsQueryKey,
	getListProjectsQueryOptions,
	useCreateProject,
} from "@tz-ps-composer/sdk/generated/projects/projects";
import { getListFrameworksQueryOptions } from "@tz-ps-composer/sdk/generated/registry/registry";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
	nameRefusal,
	nextNewName,
	projectNameProblem,
} from "@/features/forms/names";
import { TimeAxisFields } from "@/features/networks/time-axis/time-axis-fields";
import {
	defaultTimeAxis,
	timeAxisProblem,
	timeAxisTimesteps,
} from "@/features/networks/time-axis/utils";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { UNASSIGNED } from "@/features/projects/constants";
import { problemOf } from "@/lib/errors";
import { invalidatePath } from "@/lib/query-client";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { PlusIcon } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { ScrollArea } from "@/ui/scroll-area";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import { Textarea } from "@/ui/textarea";

// "/" is not allowed in a project's name, so no project can hold this value.
const NEW_PROJECT = "/new";

export function NewBlankNetworkDialog() {
	const open = useNewNetwork((state) => state.dialog === "blank");
	const project = useNewNetwork((state) => state.project);
	const close = useNewNetwork((state) => state.close);
	const [submitting, setSubmitting] = useState(false);
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next && !submitting) close();
			}}
		>
			<DialogContent
				className="flex flex-col sm:max-w-130"
				showCloseButton={!submitting}
			>
				<NewBlankNetworkForm
					initialProject={project}
					onSubmittingChange={setSubmitting}
					onDone={close}
				/>
			</DialogContent>
		</Dialog>
	);
}

function FieldError({ id, children }: { id: string; children: ReactNode }) {
	return (
		<p id={id} role="alert" className="text-xs text-destructive">
			{children}
		</p>
	);
}

function NewBlankNetworkForm({
	initialProject,
	onSubmittingChange,
	onDone,
}: {
	initialProject?: string;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const { t } = useLingui();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const createProject = useCreateProject();
	const createNetwork = useCreateNetwork();
	const [descriptionOpen, setDescriptionOpen] = useState(false);
	const [takenNetwork, setTakenNetwork] = useState<{
		project: string;
		name: string;
	}>();
	const [takenProject, setTakenProject] = useState<string>();
	const [problem, setProblem] = useState<string>();

	const projects = useQuery(
		getListProjectsQueryOptions({ sort: "-last_updated_at", limit: 200 }),
	);
	const frameworks = useQuery(getListFrameworksQueryOptions());

	const projectNames = projects.data?.items.map((item) => item.name) ?? [];
	const owned = projectNames.filter((name) => name !== UNASSIGNED);
	const frameworkNames = frameworks.data?.items.map((item) => item.name) ?? [];
	const defaultProject = initialProject ?? owned[0] ?? NEW_PROJECT;
	const defaultFramework: string =
		frameworkNames.find((name) => name.toLowerCase() === "pypsa") ??
		(frameworkNames.length === 1 ? (frameworkNames[0] ?? "") : "");

	const form = useForm({
		defaultValues: {
			name: "",
			description: "",
			framework: "",
			project: "",
			projectName: "",
			axis: defaultTimeAxis(),
		},
		onSubmit: async ({ value }) => {
			setProblem(undefined);
			setTakenNetwork(undefined);
			setTakenProject(undefined);
			onSubmittingChange(true);
			const name = value.name.trim();
			let project = value.project;
			try {
				if (project === NEW_PROJECT) {
					const projectName = value.projectName.trim();
					try {
						const made = await createProject.mutateAsync({
							data: { name: projectName },
						});
						project = made.name;
						// Kept if the network then fails, so a retry adds to it.
						form.setFieldValue("project", made.name);
						void invalidatePath(queryClient, getListProjectsQueryKey()[0]);
					} catch (error) {
						if (error instanceof ApiError && error.status === 409)
							setTakenProject(projectName);
						else
							setProblem(
								problemOf(error)?.detail ??
									t`Could not create the project. Try again.`,
							);
						return;
					}
				}
				const description = value.description.trim();
				const timesteps = timeAxisTimesteps(value.axis);
				const created = await createNetwork.mutateAsync({
					project,
					data: {
						name,
						framework: value.framework,
						...(description !== "" && { description }),
						...(timesteps && { timesteps }),
					},
				});
				onDone();
				void invalidatePath(queryClient, getListAllNetworksQueryKey()[0]);
				void invalidatePath(queryClient, getListProjectsQueryKey()[0]);
				void navigate({
					to: "/projects/$project/networks/$name",
					params: { project: created.project, name: created.name },
				});
			} catch (error) {
				if (error instanceof ApiError && error.status === 409)
					setTakenNetwork({ project, name });
				else
					setProblem(
						problemOf(error)?.detail ??
							t`Could not create the network. Try again.`,
					);
			} finally {
				onSubmittingChange(false);
			}
		},
	});

	const values = useStore(form.store, (state) => state.values);
	const isSubmitting = useStore(form.store, (state) => state.isSubmitting);

	const nameInput = useRef<HTMLInputElement>(null);
	const nameIsSuggested = useStore(
		form.store,
		(state) => !state.fieldMeta.name?.isDirty,
	);
	useEffect(() => {
		if (nameIsSuggested && values.name !== "") nameInput.current?.select();
	}, [nameIsSuggested, values.name]);

	const isNewProject = values.project === NEW_PROJECT;
	const networks = useQuery({
		...getListNetworksQueryOptions(values.project),
		enabled: values.project !== "" && !isNewProject,
	});
	const networksSettled =
		isNewProject || networks.isSuccess || networks.isError;
	const networkNames = networks.data?.items.map((item) => item.name) ?? [];
	const nameSuggestion = nextNewName(t`Network`, networkNames);
	const projectNameSuggestion = nextNewName(t`Project`, projectNames);

	useEffect(() => {
		if (projects.data && !form.getFieldMeta("project")?.isDirty)
			form.setFieldValue("project", defaultProject, { dontUpdateMeta: true });
	}, [form, projects.data, defaultProject]);
	useEffect(() => {
		if (frameworks.data && !form.getFieldMeta("framework")?.isDirty)
			form.setFieldValue("framework", defaultFramework, {
				dontUpdateMeta: true,
			});
	}, [form, frameworks.data, defaultFramework]);
	useEffect(() => {
		if (projects.data && !form.getFieldMeta("projectName")?.isDirty)
			form.setFieldValue("projectName", projectNameSuggestion, {
				dontUpdateMeta: true,
			});
	}, [form, projects.data, projectNameSuggestion]);
	useEffect(() => {
		if (
			values.project !== "" &&
			networksSettled &&
			!form.getFieldMeta("name")?.isDirty
		)
			form.setFieldValue("name", nameSuggestion, { dontUpdateMeta: true });
	}, [form, values.project, networksSettled, nameSuggestion]);

	const nameTaken = t`A network of that name is already in this project.`;
	const projectTaken = t`A project of that name already exists.`;
	const nameError =
		nameRefusal(values.name, networkNames, nameTaken) ??
		(takenNetwork?.project === values.project &&
		takenNetwork.name === values.name.trim()
			? nameTaken
			: undefined);
	const projectNameError = isNewProject
		? (nameRefusal(
				values.projectName,
				projectNames,
				projectTaken,
				projectNameProblem,
			) ??
			(takenProject !== undefined && takenProject === values.projectName.trim()
				? projectTaken
				: undefined))
		: undefined;
	const loadError = projects.error ?? frameworks.error;
	const shownProblem =
		problem ??
		(loadError
			? (problemOf(loadError)?.detail ??
				t`Could not load what this needs. Try again.`)
			: undefined);

	const choices =
		values.project === "" || isNewProject || owned.includes(values.project)
			? owned
			: [values.project, ...owned];
	const ready =
		projects.isSuccess &&
		frameworks.isSuccess &&
		networksSettled &&
		values.name.trim() !== "" &&
		values.framework !== "" &&
		nameError === undefined &&
		(!isNewProject ||
			(values.projectName.trim() !== "" && projectNameError === undefined)) &&
		timeAxisProblem(values.axis) === undefined;
	const submit = () => {
		if (ready && !isSubmitting) void form.handleSubmit();
	};

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				submit();
			}}
			className="flex min-h-0 flex-col gap-4"
		>
			<DialogHeader>
				<DialogTitle>{t`New blank network`}</DialogTitle>
			</DialogHeader>
			<ScrollArea className="-mx-1 flex min-h-0 flex-1 flex-col">
				<div className="grid gap-4 p-1">
					{shownProblem !== undefined && (
						<p
							role="alert"
							className="rounded-sm border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
						>
							{shownProblem}
						</p>
					)}
					<form.Field name="name">
						{(field) => (
							<div className="grid gap-1.5">
								<Label htmlFor="new-network-name">{t`Name`}</Label>
								<Input
									id="new-network-name"
									ref={nameInput}
									required
									autoFocus
									value={field.state.value}
									aria-invalid={nameError !== undefined}
									aria-describedby={
										nameError ? "new-network-name-error" : undefined
									}
									onFocus={(event) => event.currentTarget.select()}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
								{nameError !== undefined && (
									<FieldError id="new-network-name-error">
										{nameError}
									</FieldError>
								)}
							</div>
						)}
					</form.Field>
					{descriptionOpen ? (
						<form.Field name="description">
							{(field) => (
								<div className="grid gap-1.5">
									<Label htmlFor="new-network-description">{t`Description`}</Label>
									<Textarea
										id="new-network-description"
										autoFocus
										rows={3}
										value={field.state.value}
										onBlur={field.handleBlur}
										onChange={(event) => field.handleChange(event.target.value)}
									/>
								</div>
							)}
						</form.Field>
					) : (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							className="-mt-1 w-fit text-foreground-secondary"
							onClick={() => setDescriptionOpen(true)}
						>
							<PlusIcon />
							{t`Add description`}
						</Button>
					)}
					{frameworkNames.length > 1 && (
						<form.Field name="framework">
							{(field) => (
								<div className="grid gap-1.5">
									<Label htmlFor="new-network-framework">{t`Framework`}</Label>
									<Select
										value={field.state.value}
										disabled={frameworks.isPending}
										items={frameworkNames.map((name) => ({
											value: name,
											label: name,
										}))}
										onValueChange={(value) =>
											value && field.handleChange(value)
										}
									>
										<SelectTrigger id="new-network-framework">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{frameworkNames.map((name) => (
												<SelectItem key={name} value={name}>
													{name}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</div>
							)}
						</form.Field>
					)}
					<div className={isNewProject ? "grid grid-cols-2 gap-4" : "grid"}>
						<form.Field name="project">
							{(field) => (
								<div className="grid gap-1.5">
									<Label htmlFor="new-network-project">{t`Project`}</Label>
									<Select
										value={field.state.value}
										disabled={projects.isPending}
										items={[
											...choices.map((name) => ({ value: name, label: name })),
											{ value: NEW_PROJECT, label: t`New project` },
										]}
										onValueChange={(value) =>
											value && field.handleChange(value)
										}
									>
										<SelectTrigger id="new-network-project">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{choices.map((name) => (
												<SelectItem key={name} value={name}>
													{name}
												</SelectItem>
											))}
											<SelectItem value={NEW_PROJECT}>
												<PlusIcon />
												{t`New project`}
											</SelectItem>
										</SelectContent>
									</Select>
								</div>
							)}
						</form.Field>
						{isNewProject && (
							<form.Field name="projectName">
								{(field) => (
									<div className="grid gap-1.5">
										<Label htmlFor="new-network-project-name">{t`Project name`}</Label>
										<Input
											id="new-network-project-name"
											required
											value={field.state.value}
											aria-invalid={projectNameError !== undefined}
											aria-describedby={
												projectNameError
													? "new-network-project-name-error"
													: undefined
											}
											onFocus={(event) => event.currentTarget.select()}
											onBlur={field.handleBlur}
											onChange={(event) =>
												field.handleChange(event.target.value)
											}
										/>
										{projectNameError !== undefined && (
											<FieldError id="new-network-project-name-error">
												{projectNameError}
											</FieldError>
										)}
									</div>
								)}
							</form.Field>
						)}
					</div>
					<form.Field name="axis">
						{(field) => (
							<TimeAxisFields
								value={field.state.value}
								onChange={field.handleChange}
							/>
						)}
					</form.Field>
				</div>
			</ScrollArea>
			<DialogFooter>
				<Button
					type="button"
					variant="ghost"
					size="lg"
					disabled={isSubmitting}
					onClick={onDone}
				>
					{t`Cancel`}
				</Button>
				<Button type="submit" size="lg" disabled={!ready || isSubmitting}>
					{t`Create network`}
				</Button>
			</DialogFooter>
		</form>
	);
}
