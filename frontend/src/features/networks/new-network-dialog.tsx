import { PlusIcon, SpinnerIcon } from "@phosphor-icons/react";
import { useForm, useStore } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { FieldMessage } from "#/features/forms/field-message";
import { nameRefusal, nextNewName } from "#/features/forms/names";
import { readProblem } from "#/features/forms/problem";
import { shownError, useRefusal } from "#/features/forms/refusal";
import { projectLabel } from "#/features/projects/reserved-project";
import { useImportNetwork } from "#/sdk/generated/imports/imports";
import type { Network } from "#/sdk/generated/model/network";
import type { NetworkImport } from "#/sdk/generated/model/networkImport";
import {
	getListNetworksQueryKey,
	getListNetworksQueryOptions,
	useCreateNetwork,
} from "#/sdk/generated/networks/networks";
import { getListFrameworksQueryOptions } from "#/sdk/generated/registry/registry";
import { Alert, AlertDescription, AlertTitle } from "#/ui/components/alert";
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
	FieldLegend,
	FieldSet,
} from "#/ui/components/field";
import { Input } from "#/ui/components/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "#/ui/components/tabs";
import {
	fileProblem,
	importFailureWords,
	settleImport,
	stemName,
} from "./network-import";
import {
	countProblem,
	defaultStart,
	FREQUENCIES,
	type Frequency,
	generateTimesteps,
	lastTimestep,
	startProblem,
} from "./timesteps";

type NetworkField = "name" | "framework" | "timesteps" | "file";

const FIELDS: readonly NetworkField[] = ["name", "framework", "timesteps"];
const IMPORT_FIELDS: readonly NetworkField[] = ["name", "framework", "file"];

type Mode = "empty" | "load";

const DEFAULT_FRAMEWORK = "pypsa";

function preselectFramework(frameworks: readonly string[]): string | undefined {
	const fallback = frameworks.length === 1 ? frameworks[0] : undefined;
	return (
		frameworks.find((name) => name.toLowerCase() === DEFAULT_FRAMEWORK) ??
		fallback
	);
}

const FREQUENCY_ITEMS = (
	Object.entries(FREQUENCIES) as [Frequency, { label: string }][]
).map(([value, { label }]) => ({ value, label }));

function axisSummary(
	start: string,
	count: string,
	frequency: Frequency,
): string {
	if (count === "" || countProblem(count) !== undefined) {
		return "Leave the count empty for no time axis.";
	}
	const last = lastTimestep(start, Number(count), frequency);
	return last === undefined
		? "Leave the count empty for no time axis."
		: `${FREQUENCIES[frequency].label}, the last at ${last}.`;
}

function frameworkProblem(framework: string): string | undefined {
	return framework === "" ? "Choose a framework" : undefined;
}

interface NewNetworkDialogProps {
	project: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}

export function NewNetworkDialog({
	project,
	open,
	onOpenChange,
}: NewNetworkDialogProps) {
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
					<NewNetworkForm
						project={project}
						onSubmittingChange={setSubmitting}
						onDone={() => onOpenChange(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

export function NewNetworkButton({ project }: { project: string }) {
	const [open, setOpen] = useState(false);

	return (
		<>
			<Button size="lg" onClick={() => setOpen(true)}>
				<PlusIcon />
				New network
			</Button>
			<NewNetworkDialog project={project} open={open} onOpenChange={setOpen} />
		</>
	);
}

function NewNetworkForm({
	project,
	onSubmittingChange,
	onDone,
}: {
	project: string;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const createNetwork = useCreateNetwork();
	const importNetwork = useImportNetwork();
	const { refusal, reset, refuse, show, clear } = useRefusal<NetworkField>();
	const [importing, setImporting] = useState<string | undefined>(undefined);
	const [failed, setFailed] = useState<NetworkImport | undefined>(undefined);
	// An import outlives the dialog: once it is closed, what the import ends in is
	// told by a toast instead.
	const open = useRef(true);
	useEffect(() => {
		open.current = true;
		return () => {
			open.current = false;
		};
	}, []);

	const listed = useQuery(getListNetworksQueryOptions(project));
	const names = listed.data?.items.map((network) => network.name) ?? [];
	const [defaultName] = useState(() => nextNewName("New network", names));

	const installed = useQuery(getListFrameworksQueryOptions());
	const frameworks =
		installed.data?.items.map((framework) => framework.name) ?? [];
	const preselected = preselectFramework(frameworks);

	const openImported = (imported: NetworkImport) =>
		navigate({
			to: "/projects/$project/networks/$name",
			params: { project, name: imported.name },
			state: (previous) => ({ ...previous, imported }),
		});

	const landImport = async (imported: NetworkImport) => {
		if (imported.status === "succeeded") {
			await queryClient.invalidateQueries({
				queryKey: getListNetworksQueryKey(project),
			});
			if (open.current) {
				onDone();
				await openImported(imported);
			} else {
				toast.success(`Imported ${imported.name}.`, {
					action: { label: "Open", onClick: () => void openImported(imported) },
				});
			}
			return;
		}
		if (!open.current) {
			toast.error(`Could not import ${imported.file_name}.`, {
				description: importFailureWords(imported),
			});
			return;
		}
		if (imported.failure_reason !== "network-exists") {
			setFailed(imported);
			return;
		}
		const fresh = await queryClient.fetchQuery({
			...getListNetworksQueryOptions(project),
			staleTime: 0,
		});
		const free = nextNewName(
			imported.name,
			fresh.items.map((network) => network.name),
		);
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
		file: File | undefined;
	}) => {
		const file = value.file as File;
		let accepted: NetworkImport;
		onSubmittingChange(true);
		try {
			accepted = await importNetwork.mutateAsync({
				project,
				data: { file },
				params: { name: value.name.trim(), framework: value.framework },
			});
		} catch (error) {
			refuse(error, IMPORT_FIELDS);
			return;
		} finally {
			onSubmittingChange(false);
		}
		setImporting(accepted.file_name);
		try {
			await landImport(await settleImport(accepted));
		} catch (error) {
			const words =
				readProblem(error)?.detail ??
				"Could not check on the import. It may still be running.";
			if (open.current) {
				show({ fields: {}, form: words });
			} else {
				toast.error(words);
			}
		} finally {
			setImporting(undefined);
		}
	};

	const form = useForm({
		defaultValues: {
			mode: "empty" as Mode,
			name: defaultName,
			framework: preselected ?? "",
			start: defaultStart(),
			count: "",
			frequency: "hourly" as Frequency,
			file: undefined as File | undefined,
		},
		onSubmit: async ({ value }) => {
			reset();
			setFailed(undefined);
			if (value.mode === "load") {
				await submitImport(value);
				return;
			}
			const timesteps =
				value.count === ""
					? []
					: generateTimesteps(
							value.start,
							Number(value.count),
							value.frequency,
						);
			onSubmittingChange(true);
			try {
				let created: Network;
				try {
					created = await createNetwork.mutateAsync({
						project,
						data: {
							name: value.name.trim(),
							framework: value.framework,
							...(timesteps.length > 0 ? { timesteps } : {}),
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
	const suggestion =
		mode === "load" && file !== undefined
			? stemName(file, names)
			: nextNewName("New network", names);

	useEffect(() => {
		if (!form.getFieldMeta("name")?.isDirty) {
			form.setFieldValue("name", suggestion, { dontUpdateMeta: true });
		}
	}, [form, suggestion]);

	useEffect(() => {
		if (preselected !== undefined && !form.getFieldMeta("framework")?.isDirty) {
			form.setFieldValue("framework", preselected, { dontUpdateMeta: true });
		}
	}, [form, preselected]);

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
				<DialogDescription>
					{loading
						? `A network in ${projectLabel(project)} read from a model file, which becomes its first version.`
						: `An empty network in ${projectLabel(project)} on a modelling framework. Components go in afterwards.`}
				</DialogDescription>
			</DialogHeader>
			<Tabs
				className="gap-4"
				value={mode}
				onValueChange={(next: Mode) => {
					reset();
					setFailed(undefined);
					form.setFieldValue("mode", next);
				}}
			>
				<form.Subscribe selector={(state) => state.isSubmitting}>
					{(submitting) => (
						<TabsList className="w-full">
							<TabsTrigger value="empty" disabled={submitting}>
								New empty model
							</TabsTrigger>
							<TabsTrigger value="load" disabled={submitting}>
								Load a model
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
				<TabsContent value={mode}>
					<FieldGroup>
						<form.Field
							name="name"
							validators={{
								onChange: ({ value }) => nameRefusal(value, names, "network"),
							}}
						>
							{(field) => {
								const message = shownError(
									refusal.fields.name,
									field.state.meta,
								);
								return (
									<Field data-invalid={message !== undefined}>
										<FieldLabel htmlFor="new-network-name">Name</FieldLabel>
										<Input
											id="new-network-name"
											value={field.state.value}
											onBlur={field.handleBlur}
											onChange={(event) => {
												clear("name");
												field.handleChange(event.target.value);
											}}
											aria-invalid={message !== undefined}
										/>
										<FieldMessage error={message} value={field.state.value} />
									</Field>
								);
							}}
						</form.Field>
						<form.Field
							name="framework"
							validators={{ onChange: ({ value }) => frameworkProblem(value) }}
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
											<SelectTrigger
												id="new-network-framework"
												className="w-full"
												onBlur={field.handleBlur}
												aria-invalid={message !== undefined}
											>
												<SelectValue placeholder="Select a framework" />
											</SelectTrigger>
											<SelectContent>
												{frameworks.map((framework) => (
													<SelectItem key={framework} value={framework}>
														{framework}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
										<FieldMessage
											error={message}
											description="The framework the network is modelled in."
										/>
									</Field>
								);
							}}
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
											<FieldLabel htmlFor="new-network-file">
												Model file
											</FieldLabel>
											<Input
												id="new-network-file"
												type="file"
												accept=".nc"
												onBlur={field.handleBlur}
												onChange={(event) => {
													clear("file");
													field.handleChange(event.target.files?.[0]);
												}}
												aria-invalid={message !== undefined}
											/>
											<FieldMessage
												error={message}
												description="A NetCDF (.nc) file of up to 1 GiB."
											/>
										</Field>
									);
								}}
							</form.Field>
						) : (
							<FieldSet>
								<FieldLegend variant="label">Time axis</FieldLegend>
								<form.Field
									name="start"
									validators={{
										onChangeListenTo: ["count"],
										onChange: ({ value, fieldApi }) =>
											fieldApi.form.getFieldValue("count") === ""
												? undefined
												: startProblem(value),
									}}
								>
									{(field) => {
										const message = shownError(undefined, field.state.meta);
										return (
											<Field data-invalid={message !== undefined}>
												<FieldLabel htmlFor="new-network-start">
													First timestep
												</FieldLabel>
												<Input
													id="new-network-start"
													type="datetime-local"
													value={field.state.value}
													onBlur={field.handleBlur}
													onChange={(event) => {
														clear("timesteps");
														field.handleChange(event.target.value);
													}}
													aria-invalid={message !== undefined}
												/>
												<FieldMessage
													error={message}
													description="The labels carry no time zone."
												/>
											</Field>
										);
									}}
								</form.Field>
								<div className="grid grid-cols-2 gap-4">
									<form.Field
										name="count"
										validators={{
											onChange: ({ value }) => countProblem(value),
										}}
									>
										{(field) => {
											const message = shownError(
												refusal.fields.timesteps,
												field.state.meta,
											);
											return (
												<Field data-invalid={message !== undefined}>
													<FieldLabel htmlFor="new-network-count">
														Count
													</FieldLabel>
													<Input
														id="new-network-count"
														inputMode="numeric"
														placeholder="None"
														value={field.state.value}
														onBlur={field.handleBlur}
														onChange={(event) => {
															clear("timesteps");
															field.handleChange(event.target.value.trim());
														}}
														aria-invalid={message !== undefined}
													/>
												</Field>
											);
										}}
									</form.Field>
									<form.Field name="frequency">
										{(field) => (
											<Field>
												<FieldLabel htmlFor="new-network-frequency">
													Frequency
												</FieldLabel>
												<Select
													value={field.state.value}
													onValueChange={(next) => {
														clear("timesteps");
														field.handleChange(next ?? "hourly");
													}}
													items={FREQUENCY_ITEMS}
												>
													<SelectTrigger
														id="new-network-frequency"
														className="w-full"
													>
														<SelectValue />
													</SelectTrigger>
													<SelectContent>
														{FREQUENCY_ITEMS.map((item) => (
															<SelectItem key={item.value} value={item.value}>
																{item.label}
															</SelectItem>
														))}
													</SelectContent>
												</Select>
											</Field>
										)}
									</form.Field>
								</div>
								<form.Subscribe selector={(state) => state.values}>
									{(values) => (
										<FieldMessage
											error={
												refusal.fields.timesteps ??
												(form.getFieldMeta("count")?.isTouched
													? countProblem(values.count)
													: undefined)
											}
											description={axisSummary(
												values.start,
												values.count,
												values.frequency,
											)}
										/>
									)}
								</form.Subscribe>
							</FieldSet>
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
				{(submitting) => (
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
									"Import model"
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
				)}
			</form.Subscribe>
		</form>
	);
}
