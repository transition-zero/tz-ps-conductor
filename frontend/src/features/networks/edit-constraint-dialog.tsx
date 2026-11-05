import { WarningIcon } from "@phosphor-icons/react";
import { useStore } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { useAppForm } from "#/features/forms/app-form";
import { FieldControl, MessageInput } from "#/features/forms/field-message";
import { nameInUse, nameRefusal } from "#/features/forms/names";
import { mapProblem, problemSlug, readProblem } from "#/features/forms/problem";
import { shownError, useRefusal } from "#/features/forms/refusal";
import { track } from "#/features/product-tips/track";
import { ifMatch, settle } from "#/features/series/series-write";
import { syntaxRefusal } from "#/lib/expressions/syntax";
import type { Constraint } from "#/sdk/generated/model/constraint";
import type { Network } from "#/sdk/generated/model/network";
import {
	getGetNetworkQueryOptions,
	useWriteNetworkConstraints,
} from "#/sdk/generated/networks/networks";
import { getGetFrameworkConstraintVocabularyQueryOptions } from "#/sdk/generated/registry/registry";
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
import {
	constraintCheckQueryOptions,
	describeMatches,
	errorsOf,
	useDebounced,
	warningsOf,
} from "./constraint-check";
import { ConstraintEditor } from "./constraint-editor";
import { ExpressionReference } from "./expression-reference";

type ConstraintField = "name" | "description" | "expression";

interface Base {
	version: Network["version_id"];
	constraints: Constraint[];
}

interface Refused {
	expression: string;
	position: number;
}

// The list a check is sent, with the draft at `at` under a name no other constraint
// holds in any case, so a name still being typed cannot make the whole check a 422.
function draftList(
	constraints: readonly Constraint[],
	at: number,
	draft: { name: string; expression: string },
): Constraint[] {
	const others = constraints.filter((_, index) => index !== at);
	const taken = others.map(({ name }) => name);
	let name = draft.name.trim() || "Draft";
	for (let suffix = 2; nameInUse(name, taken) !== undefined; suffix += 1) {
		name = `Draft ${suffix}`;
	}
	const list = constraints.slice();
	list[at] = { name, expression: draft.expression };
	return list;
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
	const [refused, setRefused] = useState<Refused | undefined>(undefined);
	const [cursor, setCursor] = useState(0);
	const readingId = useId();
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
			setRefused(undefined);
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
					if (problem?.status === 422 || problem?.status === 409) {
						track("save_refused", {
							what: "constraints",
							reason: problemSlug(problem),
						});
					}
					if (
						problem !== undefined &&
						problemSlug(problem) === "precondition-failed"
					) {
						setStale(true);
					} else {
						const position = problem?.errors?.find(
							({ location }) =>
								location === `body.constraints.${at}.expression`,
						)?.position;
						if (position !== undefined) {
							setRefused({ expression: value.expression, position });
						}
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
				track("constraints_saved", { count: constraints.length });
				await settle(queryClient, network);
				toast.success(`Saved constraint ${next.name}.`);
				onDone();
			} finally {
				onSubmittingChange(false);
			}
		},
	});

	const vocabulary = useQuery(
		getGetFrameworkConstraintVocabularyQueryOptions(network.framework),
	);
	const quantities = vocabulary.data?.quantities ?? [];
	const name = useStore(form.store, (state) => state.values.name);
	const expression = useStore(form.store, (state) => state.values.expression);
	const at =
		editing === undefined
			? base.constraints.length
			: base.constraints.findIndex(({ name }) => name === editing.name);
	const draft = useMemo(() => ({ name, expression }), [name, expression]);
	const checking = useDebounced(draft);
	const sent = useMemo(
		() => (at < 0 ? [] : draftList(base.constraints, at, checking)),
		[base.constraints, at, checking],
	);
	const settledRefusal = useMemo(
		() =>
			checking.expression.trim() === ""
				? undefined
				: syntaxRefusal(checking.expression),
		[checking.expression],
	);
	const syntax =
		checking.expression === expression ? settledRefusal : undefined;
	const check = useQuery({
		...constraintCheckQueryOptions(network, sent),
		enabled:
			at >= 0 &&
			checking.expression.trim() !== "" &&
			settledRefusal === undefined,
	});
	const checked =
		checking.expression === expression &&
		!check.isPlaceholderData &&
		check.isSuccess
			? check.data.constraints[at]
			: undefined;
	const checkError =
		syntax ??
		(checked === undefined ? undefined : errorsOf(checked.problems)[0]);
	const warnings = checked === undefined ? [] : warningsOf(checked.problems);
	const underlineAt =
		refused !== undefined && refused.expression === expression
			? refused.position
			: (checkError?.position ?? undefined);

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
							<MessageInput
								id="constraint-name"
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
							<FieldControl
								error={message ?? checkError?.message}
								place="top-end"
							>
								<ConstraintEditor
									id="constraint-expression"
									network={network}
									vocabulary={quantities}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(next) => {
										clear("expression");
										field.handleChange(next);
									}}
									onCursorChange={setCursor}
									aria-describedby={readingId}
									problemAt={underlineAt}
								/>
							</FieldControl>
							{warnings.length > 0 && (
								<ul aria-label="Warnings" className="grid gap-1 text-sm">
									{warnings.map((warning) => (
										<li
											key={`${warning.position}:${warning.message}`}
											className="flex items-start gap-1 text-warning"
										>
											<WarningIcon
												aria-hidden
												className="mt-0.5 size-4 shrink-0 text-warning-accent"
											/>
											{warning.message}
										</li>
									))}
								</ul>
							)}
							{checked !== undefined && checked.quantities.length > 0 && (
								<ul
									aria-label="Matches"
									className="grid gap-0.5 font-mono text-muted-foreground text-xs"
								>
									{checked.quantities.map((count) => (
										<li key={`${count.position}`}>
											{describeMatches(count, quantities)}
										</li>
									))}
								</ul>
							)}
							<ExpressionReference
								network={network}
								mode="constraint"
								text={field.state.value}
								cursor={cursor}
								id={readingId}
							/>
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
