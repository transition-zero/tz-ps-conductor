import { useLingui } from "@lingui/react/macro";
import { useForm } from "@tanstack/react-form";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { ApiError } from "@tz-ps-composer/sdk/client";
import type { NetworkVersion } from "@tz-ps-composer/sdk/generated/model/networkVersion";
import type { Project } from "@tz-ps-composer/sdk/generated/model/project";
import {
	getGetNetworkQueryOptions,
	getListAllNetworksQueryKey,
	getListNetworkVersionsQueryOptions,
	useCopyNetwork,
} from "@tz-ps-composer/sdk/generated/networks/networks";
import {
	getListProjectsQueryKey,
	listProjects,
	useCreateProject,
} from "@tz-ps-composer/sdk/generated/projects/projects";
import { useState } from "react";
import { useMakeCopy } from "@/features/networks/use-make-copy";
import { UNASSIGNED } from "@/features/projects/constants";
import { problemOf } from "@/lib/errors";
import { invalidatePath } from "@/lib/query-client";
import { Button } from "@/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/ui/dialog";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/ui/select";
import { Skeleton } from "@/ui/skeleton";
import { toast } from "@/ui/toast";

type Source = { project: string; name: string; versionId?: string };

const allProjectsQueryOptions = () =>
	queryOptions({
		queryKey: [getListProjectsQueryKey()[0], "all"],
		queryFn: async ({ signal }) => {
			const items: Project[] = [];
			for (;;) {
				const page = await listProjects(
					{ sort: "-last_updated_at", limit: 200, offset: items.length },
					{ signal },
				);
				items.push(...page.items);
				if (page.items.length === 0 || items.length >= page.total)
					return { items };
			}
		},
	});

export function MakeCopyDialog() {
	const { t } = useLingui();
	const source = useMakeCopy((state) => state.source);
	const close = useMakeCopy((state) => state.close);
	const [submitting, setSubmitting] = useState(false);
	return (
		<Dialog
			open={source !== null}
			onOpenChange={(next) => {
				if (!next && !submitting) close();
			}}
		>
			<DialogContent className="sm:max-w-130" showCloseButton={!submitting}>
				{source && (
					<>
						<DialogHeader>
							<DialogTitle>{t`Make a copy`}</DialogTitle>
							<DialogDescription>{source.name}</DialogDescription>
						</DialogHeader>
						<MakeCopyLoader
							key={`${source.project}/${source.name}`}
							source={source}
							onSubmittingChange={setSubmitting}
							onDone={close}
						/>
					</>
				)}
			</DialogContent>
		</Dialog>
	);
}

type FormProps = {
	source: Source;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
};

function MakeCopyLoader(props: FormProps) {
	const { t } = useLingui();
	const { project, name } = props.source;
	const projects = useQuery(allProjectsQueryOptions());
	const versions = useQuery(getListNetworkVersionsQueryOptions(project, name));
	const network = useQuery(getGetNetworkQueryOptions(project, name));
	const error = projects.error ?? versions.error ?? network.error;
	if (error)
		return (
			<p role="alert" className="text-destructive">
				{problemOf(error)?.detail ?? t`Could not load this network. Try again.`}
			</p>
		);
	if (!projects.data || !versions.data || !network.data)
		return <Skeleton className="h-44 rounded-sm" />;
	return (
		<MakeCopyForm
			{...props}
			projects={projects.data.items}
			versions={versions.data.items}
			current={network.data.version_id ?? ""}
		/>
	);
}

function MakeCopyForm({
	source,
	projects,
	versions,
	current,
	onSubmittingChange,
	onDone,
}: FormProps & {
	projects: Project[];
	versions: NetworkVersion[];
	current: string;
}) {
	const { t, i18n } = useLingui();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const createProject = useCreateProject();
	const copyNetwork = useCopyNetwork();
	const [taken, setTaken] = useState<string>();
	const [problem, setProblem] = useState<string>();

	const newProject = t`New Project 1`;
	const owned = projects
		.map((project) => project.name)
		.filter((name) => name !== UNASSIGNED);
	const choices =
		owned.length === 0
			? [newProject]
			: source.project === UNASSIGNED || owned.includes(source.project)
				? owned
				: [source.project, ...owned];
	const newest = [...versions].sort(
		(a, b) => b.version_number - a.version_number,
	);

	const form = useForm({
		defaultValues: {
			project:
				source.project === UNASSIGNED
					? (choices[0] ?? newProject)
					: source.project,
			name: t`${source.name} · copy`,
			version: source.versionId ?? current,
		},
		onSubmit: async ({ value }) => {
			setProblem(undefined);
			setTaken(undefined);
			onSubmittingChange(true);
			const name = value.name.trim();
			try {
				if (owned.length === 0) {
					await createProject
						.mutateAsync({ data: { name: value.project } })
						.catch((error) => {
							if (!(error instanceof ApiError && error.status === 409))
								throw error;
						});
					void invalidatePath(queryClient, getListProjectsQueryKey()[0]);
				}
				const copy = await copyNetwork.mutateAsync({
					project: source.project,
					name: source.name,
					data: {
						project: value.project,
						name,
						...(value.version && { version_id: value.version }),
					},
				});
				toast.add({
					title: t`Copy saved`,
					description: t`A copy you can change without touching the original.`,
					type: "success",
				});
				onDone();
				void invalidatePath(queryClient, getListProjectsQueryKey()[0]);
				void invalidatePath(queryClient, getListAllNetworksQueryKey()[0]);
				void navigate({
					to: "/projects/$project/networks/$name",
					params: { project: copy.project, name: copy.name },
				});
			} catch (error) {
				const detail =
					problemOf(error)?.detail ?? t`Could not make the copy. Try again.`;
				if (error instanceof ApiError && error.status === 409) {
					if (form.state.values.name.trim() === name) setTaken(detail);
				} else setProblem(detail);
			} finally {
				onSubmittingChange(false);
			}
		},
	});

	const versionLabel = (version: NetworkVersion) =>
		version.version_id === current
			? t`v${i18n.number(version.version_number)} · Current · ${version.title}`
			: t`v${i18n.number(version.version_number)} · ${version.title}`;

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				if (!form.state.isSubmitting && form.state.values.name.trim() !== "")
					void form.handleSubmit();
			}}
			className="grid gap-4"
		>
			{problem !== undefined && (
				<p
					role="alert"
					className="rounded-sm border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
				>
					{problem}
				</p>
			)}
			<form.Field name="project">
				{(field) => (
					<div className="grid gap-1.5">
						<Label htmlFor="make-copy-project">{t`Project`}</Label>
						<Select
							value={field.state.value}
							onValueChange={(value) => value && field.handleChange(value)}
						>
							<SelectTrigger id="make-copy-project">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{choices.map((choice) => (
									<SelectItem key={choice} value={choice}>
										{choice}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				)}
			</form.Field>
			<form.Field name="name">
				{(field) => (
					<div className="grid gap-1.5">
						<Label htmlFor="make-copy-name">{t`Name`}</Label>
						<Input
							id="make-copy-name"
							required
							value={field.state.value}
							aria-invalid={taken !== undefined}
							aria-describedby={taken ? "make-copy-name-error" : undefined}
							onFocus={(event) => event.currentTarget.select()}
							onBlur={field.handleBlur}
							onChange={(event) => {
								setTaken(undefined);
								field.handleChange(event.target.value);
							}}
						/>
						{taken !== undefined && (
							<p
								id="make-copy-name-error"
								role="alert"
								className="text-xs text-destructive"
							>
								{taken}
							</p>
						)}
					</div>
				)}
			</form.Field>
			<form.Field name="version">
				{(field) => (
					<div className="grid gap-1.5">
						<Label htmlFor="make-copy-version">{t`From version`}</Label>
						<Select
							value={field.state.value}
							onValueChange={(value) => value && field.handleChange(value)}
							items={newest.map((version) => ({
								value: version.version_id,
								label: versionLabel(version),
							}))}
						>
							<SelectTrigger
								id="make-copy-version"
								aria-describedby="make-copy-version-hint"
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{newest.map((version) => (
									<SelectItem
										key={version.version_id}
										value={version.version_id}
									>
										{versionLabel(version)}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<p
							id="make-copy-version-hint"
							className="text-xs text-muted-foreground"
						>
							{t`Copies that version's inputs. Drafts, results and History stay with the original.`}
						</p>
					</div>
				)}
			</form.Field>
			<form.Subscribe
				selector={(state) =>
					[state.values.name.trim() === "", state.isSubmitting] as const
				}
			>
				{([blank, submitting]) => (
					<DialogFooter>
						<Button
							type="button"
							variant="ghost"
							size="lg"
							disabled={submitting}
							onClick={onDone}
						>
							{t`Cancel`}
						</Button>
						<Button type="submit" size="lg" disabled={blank || submitting}>
							{t`Make a copy`}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
