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

type NetworkField = "name" | "framework";

const FIELDS: readonly NetworkField[] = ["name", "framework"];

// No route lists the registered frameworks; PyPSA is the one the API ships.
const DEFAULT_FRAMEWORK = "PyPSA";

function frameworkProblem(framework: string): string | undefined {
	return framework.trim().length === 0 ? "Enter a framework" : undefined;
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

	const form = useForm({
		defaultValues: { name: defaultName, framework: DEFAULT_FRAMEWORK },
		onSubmit: async ({ value }) => {
			setRefusal({ fields: {} });
			onSubmittingChange(true);
			try {
				let created: Network;
				try {
					created = await createNetwork.mutateAsync({
						project,
						data: {
							name: value.name.trim(),
							framework: value.framework.trim(),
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
								<Input
									id="new-network-framework"
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => {
										clearRefusal("framework");
										field.handleChange(event.target.value);
									}}
									aria-invalid={message !== undefined}
								/>
								<FieldMessage
									error={message}
									value={field.state.value}
									description="The framework the network is modelled in."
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
							{submitting ? "Creating…" : "Create network"}
						</Button>
					</DialogFooter>
				)}
			</form.Subscribe>
		</form>
	);
}
