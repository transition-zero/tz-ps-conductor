import { CaretUpDownIcon } from "@phosphor-icons/react";
import { useStore } from "@tanstack/react-form";
import { useQuery } from "@tanstack/react-query";
import {
	type ComponentProps,
	type ReactNode,
	useEffect,
	useState,
} from "react";
import { ProjectsBoundary } from "#/features/explorer/projects-boundary";
import { useAppForm } from "#/features/forms/app-form";
import {
	FieldControl,
	FieldMessage,
	MessageInput,
} from "#/features/forms/field-message";
import { nameRefusal } from "#/features/forms/names";
import { shownError, useRefusal } from "#/features/forms/refusal";
import { projectLabel } from "#/features/projects/reserved-project";
import { ProjectPickerList } from "#/features/shell/project-picker";
import type { Network } from "#/sdk/generated/model/network";
import { getListNetworksQueryOptions } from "#/sdk/generated/networks/networks";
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
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "#/ui/components/popover";
import { Skeleton } from "#/ui/components/skeleton";
import { Textarea } from "#/ui/components/textarea";
import {
	COPY_FIELDS,
	type CopyField,
	DraftNotCopied,
	suggestName,
	useCopyNetworkInto,
	useSourceVersions,
	VersionSelect,
} from "./copy-network";

interface SaveAsNetworkDialogProps {
	project: string;
	name: string;
	versionId?: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

export function SaveAsNetworkButton({
	project,
	name,
	versionId,
	size,
	children,
}: {
	project: string;
	name: string;
	versionId: string;
	children: ReactNode;
} & Pick<ComponentProps<typeof Button>, "size">) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<Button variant="outline" size={size} onClick={() => setOpen(true)}>
				{children}
			</Button>
			<SaveAsNetworkDialog
				project={project}
				name={name}
				versionId={versionId}
				open={open}
				onOpenChange={setOpen}
			/>
		</>
	);
}

export function SaveAsNetworkDialog({
	project,
	name,
	versionId,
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
						versionId={versionId}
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
	versionId,
	onSubmittingChange,
	onDone,
}: {
	project: string;
	name: string;
	versionId: string | undefined;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const { copy, land } = useCopyNetworkInto();
	const [picking, setPicking] = useState(false);
	const { refusal, reset, refuse, clear } = useRefusal<CopyField>();
	const { current, items: versionItems } = useSourceVersions({ project, name });
	const initialVersion = versionId ?? current;

	const form = useAppForm({
		defaultValues: {
			project,
			name: "",
			versionId: initialVersion,
			description: "",
		},
		onSubmit: async ({ value }) => {
			reset();
			onSubmittingChange(true);
			try {
				let created: Network;
				try {
					created = await copy({ project, name }, value);
				} catch (error) {
					refuse(error, COPY_FIELDS);
					return;
				}
				await land(created, project, onDone);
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
		if (initialVersion !== "" && !form.getFieldMeta("versionId")?.isDirty) {
			form.setFieldValue("versionId", initialVersion, { dontUpdateMeta: true });
		}
	}, [form, initialVersion]);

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
			<DraftNotCopied project={project} name={name} />
			{refusal.form !== undefined && <FieldError>{refusal.form}</FieldError>}
			<FieldGroup>
				<form.Field name="project">
					{(field) => {
						const message = refusal.fields.project;
						return (
							<Field data-invalid={message !== undefined}>
								<FieldLabel htmlFor="save-as-project">Project</FieldLabel>
								<Popover open={picking} onOpenChange={setPicking}>
									<FieldControl error={message}>
										<PopoverTrigger
											role="combobox"
											render={
												<Button
													id="save-as-project"
													type="button"
													variant="outline"
													className="w-full justify-between font-normal"
												/>
											}
										>
											{projectLabel(field.state.value)}
											<CaretUpDownIcon className="text-muted-foreground" />
										</PopoverTrigger>
									</FieldControl>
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
													clear("project");
													clear("name");
													field.handleChange(picked);
												}}
											/>
										</ProjectsBoundary>
									</PopoverContent>
								</Popover>
								<FieldMessage description="The project the new network goes into." />
							</Field>
						);
					}}
				</form.Field>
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
								<FieldLabel htmlFor="save-as-name">Name</FieldLabel>
								<MessageInput
									id="save-as-name"
									error={message}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => {
										clear("name");
										field.handleChange(event.target.value);
									}}
								/>
							</Field>
						);
					}}
				</form.Field>
				<form.Field name="versionId">
					{(field) => (
						<VersionSelect
							id="save-as-version"
							value={field.state.value}
							items={versionItems}
							error={refusal.fields.version_id}
							onChange={(next) => {
								clear("version_id");
								field.handleChange(next);
							}}
						/>
					)}
				</form.Field>
				<form.Field name="description">
					{(field) => {
						const message = refusal.fields.description;
						return (
							<Field data-invalid={message !== undefined}>
								<FieldLabel htmlFor="save-as-description">
									Description
								</FieldLabel>
								<FieldControl error={message} place="top-end">
									<Textarea
										id="save-as-description"
										value={field.state.value}
										onBlur={field.handleBlur}
										onChange={(event) => {
											clear("description");
											field.handleChange(event.target.value);
										}}
									/>
								</FieldControl>
								<FieldMessage description="Saved with the new network's first version." />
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
