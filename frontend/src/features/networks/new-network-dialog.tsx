import { PlusIcon } from "@phosphor-icons/react";
import { useForm } from "@tanstack/react-form";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { nameProblem } from "#/features/projects/names";
import { mapProblem, type ProblemMapping } from "#/features/projects/problem";
import { projectLabel } from "#/features/projects/reserved-project";
import type { Network } from "#/sdk/generated/model/network";
import {
	getListNetworksQueryKey,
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
	FieldDescription,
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
	if (framework.length === 0) {
		return "Enter a framework";
	}
	return framework.trim() === framework
		? undefined
		: "Remove the spaces at the start or end";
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
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				{open && (
					<NewNetworkForm
						project={project}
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
	onDone,
}: {
	project: string;
	onDone: () => void;
}) {
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const createNetwork = useCreateNetwork();
	const [refusal, setRefusal] = useState<ProblemMapping<NetworkField>>({
		fields: {},
	});

	const form = useForm({
		defaultValues: { name: "", framework: DEFAULT_FRAMEWORK },
		onSubmit: async ({ value }) => {
			setRefusal({ fields: {} });
			let created: Network;
			try {
				created = await createNetwork.mutateAsync({ project, data: value });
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
		},
	});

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
					validators={{ onChange: ({ value }) => nameProblem(value) }}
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
								<FieldError>{message}</FieldError>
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
								{message !== undefined ? (
									<FieldError>{message}</FieldError>
								) : (
									<FieldDescription>
										The framework the network is modelled in.
									</FieldDescription>
								)}
							</Field>
						);
					}}
				</form.Field>
			</FieldGroup>
			<DialogFooter>
				<Button type="button" variant="outline" onClick={onDone}>
					Cancel
				</Button>
				<form.Subscribe selector={(state) => state.isSubmitting}>
					{(submitting) => (
						<Button type="submit" disabled={submitting}>
							{submitting ? "Creating…" : "Create network"}
						</Button>
					)}
				</form.Subscribe>
			</DialogFooter>
		</form>
	);
}
