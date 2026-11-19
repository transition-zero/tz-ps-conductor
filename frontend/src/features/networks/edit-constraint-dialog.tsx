import { useStore } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Constraint } from "@tz-ps-conductor/sdk/generated/model/constraint";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model/networkVersion";
import {
	getGetNetworkQueryOptions,
	useWriteNetworkConstraints,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getGetFrameworkConstraintVocabularyQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import { useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { followVersion } from "#/features/components/draft/store";
import { useAppForm } from "#/features/forms/app-form";
import { FieldControl, MessageInput } from "#/features/forms/field-message";
import { nameRefusal } from "#/features/forms/names";
import { mapProblem, problemSlug, readProblem } from "#/features/forms/problem";
import { shownError, useRefusal } from "#/features/forms/refusal";
import { track } from "#/features/product-tips/track";
import { ifMatch, settle } from "#/features/series/series-write";
import { syntaxRefusal } from "#/lib/expressions/syntax";
import { versionTitle } from "#/lib/version-title";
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
import { CheckWarnings } from "./check-warnings";
import {
	constraintCheckQueryOptions,
	describeMatches,
	draftList,
	useDebounced,
} from "./constraint-check";
import { ConstraintEditor } from "./constraint-editor";
import { ExpressionHelp } from "./expression-help";
import { type Refused, useExpressionProblems } from "./expression-problems";
import { ExpressionReference } from "./expression-reference";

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
				let written: NetworkVersion;
				try {
					written = await write.mutateAsync({
						project,
						name: networkName,
						data: {
							constraints,
							title: versionTitle(
								editing === undefined ? "Add" : "Edit",
								"constraint",
								next.name,
							),
						},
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
						const failing = problem?.errors?.find(
							({ location }) =>
								location === `body.constraints.${at}.expression`,
						);
						if (failing?.position !== undefined) {
							setRefused({
								expression: value.expression,
								position: failing.position,
								end: failing.end ?? null,
							});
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
				await followVersion(project, networkName, base.version, written);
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
	const problems = useExpressionProblems({
		network,
		mode: "constraint",
		vocabulary: quantities,
		expression,
		cursor,
		refused,
		problems: checked?.problems,
		evaluation: undefined,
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
							<div className="flex items-center gap-1">
								<FieldLabel htmlFor="constraint-expression">
									Expression
								</FieldLabel>
								<ExpressionHelp framework={network.framework} />
							</div>
							<FieldControl error={message ?? problems.error} place="top-end">
								<ConstraintEditor
									id="constraint-expression"
									framework={network.framework}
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
									underlines={problems.located}
									unknown={problems.unknown}
								/>
							</FieldControl>
							<CheckWarnings warnings={problems.warnings} />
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
								problem={problems.atCursor}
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
