import { PlusIcon } from "@phosphor-icons/react";
import { useForm } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { FieldMessage } from "#/features/projects/field-message";
import { nameInUse, nameProblem, nextNewName } from "#/features/projects/names";
import { mapProblem, type ProblemMapping } from "#/features/projects/problem";
import { projectLabel } from "#/features/projects/reserved-project";
import type { Network } from "#/sdk/generated/model/network";
import {
	getListNetworksQueryKey,
	getListNetworksQueryOptions,
	useCreateNetwork,
} from "#/sdk/generated/networks/networks";
import { getListFrameworksQueryOptions } from "#/sdk/generated/registry/registry";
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
import {
	countProblem,
	defaultStart,
	FREQUENCIES,
	type Frequency,
	generateTimesteps,
	lastTimestep,
	startProblem,
} from "./timesteps";

type NetworkField = "name" | "framework" | "timesteps";

const FIELDS: readonly NetworkField[] = ["name", "framework", "timesteps"];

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

export interface NewNetworkDialogProps {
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
	const [refusal, setRefusal] = useState<ProblemMapping<NetworkField>>({
		fields: {},
	});

	const listed = useQuery(getListNetworksQueryOptions(project));
	const names = listed.data?.items.map((network) => network.name) ?? [];
	const suggestion = nextNewName("New network", names);
	const [defaultName] = useState(suggestion);

	const installed = useQuery(getListFrameworksQueryOptions());
	const frameworks =
		installed.data?.items.map((framework) => framework.name) ?? [];
	const preselected = preselectFramework(frameworks);

	const form = useForm({
		defaultValues: {
			name: defaultName,
			framework: preselected ?? "",
			start: defaultStart(),
			count: "",
			frequency: "hourly" as Frequency,
		},
		onSubmit: async ({ value }) => {
			const timesteps =
				value.count === ""
					? []
					: generateTimesteps(
							value.start,
							Number(value.count),
							value.frequency,
						);
			setRefusal({ fields: {} });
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
					setRefusal(mapProblem(error, FIELDS));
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

	const clearRefusal = (field: NetworkField) =>
		setRefusal((current) => ({
			...current,
			fields: { ...current.fields, [field]: undefined },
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
				<DialogTitle>New network</DialogTitle>
				<DialogDescription>
					An empty network in {projectLabel(project)} on a modelling framework.
					Components go in afterwards.
				</DialogDescription>
			</DialogHeader>
			{refusal.form !== undefined && <FieldError>{refusal.form}</FieldError>}
			<FieldGroup>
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
								<FieldLabel htmlFor="new-network-name">Name</FieldLabel>
								<Input
									id="new-network-name"
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => {
										clearRefusal("name");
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
						const message =
							refusal.fields.framework ??
							(field.state.meta.isTouched
								? field.state.meta.errors[0]
								: undefined);
						return (
							<Field data-invalid={message !== undefined}>
								<FieldLabel htmlFor="new-network-framework">
									Framework
								</FieldLabel>
								<Select
									value={field.state.value === "" ? null : field.state.value}
									onValueChange={(next) => {
										clearRefusal("framework");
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
							const message = field.state.meta.isTouched
								? field.state.meta.errors[0]
								: undefined;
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
											clearRefusal("timesteps");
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
							validators={{ onChange: ({ value }) => countProblem(value) }}
						>
							{(field) => {
								const message =
									refusal.fields.timesteps ??
									(field.state.meta.isTouched
										? field.state.meta.errors[0]
										: undefined);
								return (
									<Field data-invalid={message !== undefined}>
										<FieldLabel htmlFor="new-network-count">Count</FieldLabel>
										<Input
											id="new-network-count"
											inputMode="numeric"
											placeholder="None"
											value={field.state.value}
											onBlur={field.handleBlur}
											onChange={(event) => {
												clearRefusal("timesteps");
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
											clearRefusal("timesteps");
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
							{submitting ? "Creating…" : "Create network"}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
