import { CaretUpDownIcon, WarningIcon } from "@phosphor-icons/react";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useDraft } from "#/features/components/use-draft";
import { ProjectPickerList } from "#/features/explorer/project-picker";
import { ProjectsBoundary } from "#/features/explorer/projects-boundary";
import { FieldMessage } from "#/features/projects/field-message";
import { nameInUse, nameProblem, nextNewName } from "#/features/projects/names";
import { mapProblem, type ProblemMapping } from "#/features/projects/problem";
import { projectLabel } from "#/features/projects/reserved-project";
import type { Network } from "#/sdk/generated/model/network";
import {
	getGetNetworkQueryOptions,
	getListNetworksQueryKey,
	getListNetworksQueryOptions,
	getListNetworkVersionsQueryOptions,
	useCopyNetwork,
} from "#/sdk/generated/networks/networks";
import { Button } from "#/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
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
import { Input } from "#/ui/components/input";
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
import { Textarea } from "#/ui/components/textarea";

type CopyField = "project" | "name" | "version_id" | "description";

const FIELDS: readonly CopyField[] = [
	"project",
	"name",
	"version_id",
	"description",
];

function suggestName(source: string, names: readonly string[]): string {
	return nameInUse(source, names) === undefined
		? source
		: nextNewName(source, names);
}

export interface SaveAsNetworkDialogProps {
	project: string;
	name: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

export function SaveAsNetworkDialog({
	project,
	name,
	open,
	onOpenChange,
}: SaveAsNetworkDialogProps) {
	const [submitting, setSubmitting] = useState(false);

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (next || !submitting) {
					onOpenChange(next);
				}
			}}
		>
			<DialogContent className="sm:max-w-md">
				{open && (
					<SaveAsNetworkForm
						project={project}
						name={name}
						onSubmittingChange={setSubmitting}
						onDone={() => onOpenChange(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function SaveAsNetworkForm({
	project,
	name,
	onSubmittingChange,
	onDone,
}: {
	project: string;
	name: string;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const copyNetwork = useCopyNetwork();
	const draft = useDraft(project, name);
	const [picking, setPicking] = useState(false);
	const [refusal, setRefusal] = useState<ProblemMapping<CopyField>>({
		fields: {},
	});

	const source = useQuery(getGetNetworkQueryOptions(project, name));
	const current = source.data?.version_id ?? "";
	const versions = useQuery(getListNetworkVersionsQueryOptions(project, name));
	const versionItems = [...(versions.data?.items ?? [])]
		.reverse()
		.map((version) => ({
			value: version.version_id,
			label: `v${version.version_number} ${version.title}`,
		}));

	const form = useForm({
		defaultValues: {
			project,
			name: "",
			versionId: current,
			description: "",
		},
		onSubmit: async ({ value }) => {
			const description = value.description.trim();
			setRefusal({ fields: {} });
			onSubmittingChange(true);
			try {
				let created: Network;
				try {
					created = await copyNetwork.mutateAsync({
						project,
						name,
						data: {
							name: value.name.trim(),
							project: value.project,
							...(value.versionId === ""
								? {}
								: { version_id: value.versionId }),
							...(description === "" ? {} : { description }),
						},
					});
				} catch (error) {
					setRefusal(mapProblem(error, FIELDS));
					return;
				}
				await Promise.all(
					[project, created.project].map((listed) =>
						queryClient.invalidateQueries({
							queryKey: getListNetworksQueryKey(listed),
						}),
					),
				);
				toast.success(
					`Created ${created.name} in ${projectLabel(created.project)}.`,
				);
				onDone();
				await navigate({
					to: "/projects/$project/networks/$name",
					params: { project: created.project, name: created.name },
				});
			} finally {
				onSubmittingChange(false);
			}
		},
	});

	const target = useStore(form.store, (state) => state.values.project);
	const listed = useQuery(getListNetworksQueryOptions(target));
	const names = listed.data?.items.map((network) => network.name) ?? [];
	const suggestion = suggestName(name, names);

	useEffect(() => {
		if (!form.getFieldMeta("name")?.isDirty) {
			form.setFieldValue("name", suggestion, { dontUpdateMeta: true });
		}
	}, [form, suggestion]);

	// The in-use check reads the chosen project's names, so a name typed for one
	// project is checked again when the project, or its listing, changes.
	useEffect(() => {
		if (listed.data !== undefined && form.getFieldMeta("name")?.isTouched) {
			void form.validateField("name", "change");
		}
	}, [form, listed.data]);

	useEffect(() => {
		if (current !== "" && !form.getFieldMeta("versionId")?.isDirty) {
			form.setFieldValue("versionId", current, { dontUpdateMeta: true });
		}
	}, [form, current]);

	const clearRefusal = (field: CopyField) =>
		setRefusal((held) => ({
			...held,
			fields: { ...held.fields, [field]: undefined },
		}));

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
				<DialogTitle>Save as new network</DialogTitle>
				<DialogDescription>
					Copies a version of {name} into a new network, in this project or
					another. Results are not copied.
				</DialogDescription>
			</DialogHeader>
			{draft !== undefined && draft.entries.length > 0 && (
				<p className="flex items-center gap-1.5 text-sm text-warning">
					<WarningIcon aria-hidden className="size-4 shrink-0" />
					Your unsaved draft on {name} is not copied.
				</p>
			)}
			{refusal.form !== undefined && <FieldError>{refusal.form}</FieldError>}
			<FieldGroup>
				<form.Field name="project">
					{(field) => {
						const message = refusal.fields.project;
						return (
							<Field data-invalid={message !== undefined}>
								<FieldLabel htmlFor="save-as-project">Project</FieldLabel>
								<Popover open={picking} onOpenChange={setPicking}>
									<PopoverTrigger
										role="combobox"
										render={
											<Button
												id="save-as-project"
												type="button"
												variant="outline"
												className="w-full justify-between font-normal"
												aria-invalid={message !== undefined}
											/>
										}
									>
										{projectLabel(field.state.value)}
										<CaretUpDownIcon className="text-muted-foreground" />
									</PopoverTrigger>
									<PopoverContent
										align="start"
										className="w-(--anchor-width) p-0"
									>
										<ProjectsBoundary
											fallback={<Skeleton className="m-2 h-8" />}
										>
											<ProjectPickerList
												current={field.state.value}
												currentNote="selected"
												onPick={(picked) => {
													setPicking(false);
													clearRefusal("project");
													clearRefusal("name");
													field.handleChange(picked);
												}}
											/>
										</ProjectsBoundary>
									</PopoverContent>
								</Popover>
								<FieldMessage
									error={message}
									description="The project the new network goes into."
								/>
							</Field>
						);
					}}
				</form.Field>
				<form.Field
					name="name"
					validators={{
						onChange: ({ value }) => {
							const held = nameInUse(value, names);
							return (
								nameProblem(value) ??
								(held === undefined
									? undefined
									: `A network named ${held} already exists.`)
							);
						},
					}}
				>
					{(field) => {
						const message =
							refusal.fields.name ??
							(field.state.meta.isTouched
								? field.state.meta.errors[0]
								: undefined);
						return (
							<Field data-invalid={message !== undefined}>
								<FieldLabel htmlFor="save-as-name">Name</FieldLabel>
								<Input
									id="save-as-name"
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => {
										clearRefusal("name");
										field.handleChange(event.target.value);
									}}
									aria-invalid={message !== undefined}
								/>
								<FieldMessage
									error={message}
									value={field.state.value}
									description={`Not already used in ${projectLabel(target)}.`}
								/>
							</Field>
						);
					}}
				</form.Field>
				<form.Field name="versionId">
					{(field) => {
						const message = refusal.fields.version_id;
						return (
							<Field data-invalid={message !== undefined}>
								<FieldLabel htmlFor="save-as-version">From version</FieldLabel>
								<Select
									value={field.state.value === "" ? null : field.state.value}
									onValueChange={(next) => {
										clearRefusal("version_id");
										field.handleChange(next ?? "");
									}}
									items={versionItems}
								>
									<SelectTrigger
										id="save-as-version"
										className="w-full"
										aria-invalid={message !== undefined}
									>
										<SelectValue placeholder="The current version" />
									</SelectTrigger>
									<SelectContent>
										{versionItems.map((item) => (
											<SelectItem key={item.value} value={item.value}>
												{item.label}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
								<FieldMessage
									error={message}
									description="The current version unless you choose another."
								/>
							</Field>
						);
					}}
				</form.Field>
				<form.Field name="description">
					{(field) => {
						const message = refusal.fields.description;
						return (
							<Field data-invalid={message !== undefined}>
								<FieldLabel htmlFor="save-as-description">
									Description
								</FieldLabel>
								<Textarea
									id="save-as-description"
									placeholder="Optional"
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => {
										clearRefusal("description");
										field.handleChange(event.target.value);
									}}
									aria-invalid={message !== undefined}
								/>
								<FieldMessage
									error={message}
									description="Saved with the new network's first version."
								/>
							</Field>
						);
					}}
				</form.Field>
			</FieldGroup>
			<form.Subscribe selector={(state) => state.isSubmitting}>
				{(submitting) => (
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
							{submitting ? "Saving…" : "Save"}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
