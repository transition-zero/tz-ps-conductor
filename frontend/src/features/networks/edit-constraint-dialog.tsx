import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { useAppForm } from "#/features/forms/app-form";
import { FieldMessage } from "#/features/forms/field-message";
import { nameRefusal } from "#/features/forms/names";
import { mapProblem, problemSlug, readProblem } from "#/features/forms/problem";
import { shownError, useRefusal } from "#/features/forms/refusal";
import { ifMatch, settle } from "#/features/series/series-write";
import type { Constraint } from "#/sdk/generated/model/constraint";
import type { Network } from "#/sdk/generated/model/network";
import {
	getGetNetworkQueryOptions,
	useWriteNetworkConstraints,
} from "#/sdk/generated/networks/networks";
import {
	Alert,
	AlertAction,
	AlertDescription,
	AlertTitle,
} from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { Field, FieldError, FieldLabel } from "#/ui/components/field";
import { Input } from "#/ui/components/input";
import { Textarea } from "#/ui/components/textarea";

type ConstraintField = "name" | "description" | "expression";

interface Base {
	version: Network["version_id"];
	constraints: Constraint[];
}

export function ConstraintDialog({
	network,
	editing,
	open,
	onOpenChange,
}: {
	network: Network;
	editing?: Constraint;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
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
			<DialogContent className="sm:max-w-xl">
				{open && (
					<ConstraintForm
						network={network}
						editing={editing}
						onSubmittingChange={setSubmitting}
						onDone={() => onOpenChange(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function ConstraintForm({
	network,
	editing,
	onSubmittingChange,
	onDone,
}: {
	network: Network;
	editing: Constraint | undefined;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
}) {
	const queryClient = useQueryClient();
	const { project, name: networkName } = network;
	const [base, setBase] = useState<Base>({
		version: network.version_id,
		constraints: network.constraints ?? [],
	});
	const [stale, setStale] = useState(false);
	const [reloadError, setReloadError] = useState<string | undefined>(undefined);
	const { refusal, reset, show, clear } = useRefusal<ConstraintField>();
	const write = useWriteNetworkConstraints({
		request: { headers: ifMatch(base.version) },
	});

	const reload = async () => {
		setReloadError(undefined);
		try {
			const fresh = await queryClient.fetchQuery({
				...getGetNetworkQueryOptions(project, networkName),
				staleTime: 0,
			});
			setBase({
				version: fresh.version_id,
				constraints: fresh.constraints ?? [],
			});
			setStale(false);
		} catch (error) {
			setReloadError(
				readProblem(error)?.detail ?? `Could not reload ${networkName}.`,
			);
		}
	};

	const otherNames = base.constraints
		.map(({ name }) => name)
		.filter((name) => name !== editing?.name);

	const form = useAppForm({
		defaultValues: {
			name: editing?.name ?? "",
			description: editing?.description ?? "",
			expression: editing?.expression ?? "",
		},
		onSubmit: async ({ value }) => {
			reset();
			const next: Constraint = {
				name: value.name.trim(),
				expression: value.expression,
				description: value.description.trim(),
			};
			const at =
				editing === undefined
					? base.constraints.length
					: base.constraints.findIndex(({ name }) => name === editing.name);
			if (at < 0) {
				show({
					fields: {},
					form: `${editing?.name} is no longer in ${networkName}. Close this and start again.`,
				});
				return;
			}
			const constraints = base.constraints.slice();
			constraints[at] = next;
			onSubmittingChange(true);
			try {
				try {
					await write.mutateAsync({
						project,
						name: networkName,
						data: { constraints },
					});
				} catch (error) {
					const problem = readProblem(error);
					if (
						problem !== undefined &&
						problemSlug(problem) === "precondition-failed"
					) {
						setStale(true);
					} else {
						const located = mapProblem(error, [
							`constraints.${at}.name`,
							`constraints.${at}.expression`,
							"constraints",
						]);
						show({
							fields: {
								name:
									located.fields[`constraints.${at}.name`] ??
									located.fields.constraints,
								expression: located.fields[`constraints.${at}.expression`],
							},
							form: located.form,
						});
					}
					return;
				}
				await settle(queryClient, network);
				toast.success(`Saved constraint ${next.name}.`);
				onDone();
			} finally {
				onSubmittingChange(false);
			}
		},
	});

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
				<DialogTitle>
					{editing === undefined ? "Add constraint" : "Edit constraint"}
				</DialogTitle>
				<DialogDescription>
					Saves {networkName} as a new version holding every constraint.
				</DialogDescription>
			</DialogHeader>
			{stale && (
				<Alert variant="destructive">
					<AlertTitle>{networkName} changed since you opened it.</AlertTitle>
					<AlertDescription>
						{reloadError ??
							"Reload it to save against the version it holds now."}
					</AlertDescription>
					<AlertAction>
						<Button size="sm" variant="outline" onClick={() => void reload()}>
							Reload
						</Button>
					</AlertAction>
				</Alert>
			)}
			{refusal.form !== undefined && <FieldError>{refusal.form}</FieldError>}
			<form.Field
				name="name"
				validators={{
					onChange: ({ value }) =>
						nameRefusal(value, otherNames, "constraint", (name) =>
							name.trim() === "" ? "Enter a name" : undefined,
						),
				}}
			>
				{(field) => {
					const message = shownError(refusal.fields.name, field.state.meta);
					return (
						<Field data-invalid={message !== undefined}>
							<FieldLabel htmlFor="constraint-name">Name</FieldLabel>
							<Input
								id="constraint-name"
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
			<form.Field name="description">
				{(field) => (
					<Field>
						<FieldLabel htmlFor="constraint-description">
							Description (optional)
						</FieldLabel>
						<Input
							id="constraint-description"
							value={field.state.value}
							onBlur={field.handleBlur}
							onChange={(event) => field.handleChange(event.target.value)}
						/>
					</Field>
				)}
			</form.Field>
			<form.Field
				name="expression"
				validators={{
					onChange: ({ value }) =>
						value.trim() === "" ? "Enter an expression" : undefined,
				}}
			>
				{(field) => {
					const message = shownError(
						refusal.fields.expression,
						field.state.meta,
					);
					return (
						<Field data-invalid={message !== undefined}>
							<FieldLabel htmlFor="constraint-expression">
								Expression
							</FieldLabel>
							<Textarea
								id="constraint-expression"
								rows={4}
								spellCheck={false}
								className="font-mono"
								value={field.state.value}
								onBlur={field.handleBlur}
								onChange={(event) => {
									clear("expression");
									field.handleChange(event.target.value);
								}}
								aria-invalid={message !== undefined}
							/>
							<FieldMessage error={message} />
						</Field>
					);
				}}
			</form.Field>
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
