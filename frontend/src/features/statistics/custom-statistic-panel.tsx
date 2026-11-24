import { useStore } from "@tanstack/react-form";
import {
	keepPreviousData,
	useQuery,
	useQueryClient,
} from "@tanstack/react-query";
import { syntaxRefusal } from "@tz-ps-conductor/sdk/expressions/syntax";
import type { DerivedValue } from "@tz-ps-conductor/sdk/generated/model/derivedValue";
import type { DerivedValueResult } from "@tz-ps-conductor/sdk/generated/model/derivedValueResult";
import type { DerivedValueResults } from "@tz-ps-conductor/sdk/generated/model/derivedValueResults";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import type { NetworkVersion } from "@tz-ps-conductor/sdk/generated/model/networkVersion";
import {
	getGetNetworkQueryOptions,
	useWriteNetworkDerivedValues,
} from "@tz-ps-conductor/sdk/generated/networks/networks";
import { getGetFrameworkConstraintVocabularyQueryOptions } from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	calculateRunDerivedValues,
	getCalculateRunDerivedValuesMutationKey,
} from "@tz-ps-conductor/sdk/generated/runs/runs";
import { type ReactNode, useEffect, useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { followVersion } from "#/features/components/draft/store";
import { useAppForm } from "#/features/forms/app-form";
import { FieldControl, MessageInput } from "#/features/forms/field-message";
import { nameRefusal, nextNewName } from "#/features/forms/names";
import { mapProblem, problemSlug, readProblem } from "#/features/forms/problem";
import { shownError, useRefusal } from "#/features/forms/refusal";
import { CheckWarnings } from "#/features/networks/check-warnings";
import {
	derivedValueCheckQueryOptions,
	draftList,
	useDebounced,
} from "#/features/networks/constraint-check";
import { ConstraintEditor } from "#/features/networks/constraint-editor";
import { DeleteListedDialog } from "#/features/networks/delete-listed-dialog";
import {
	type Refused,
	useExpressionProblems,
} from "#/features/networks/expression-problems";
import { ExpressionReference } from "#/features/networks/expression-reference";
import { ifMatch, settle } from "#/features/series/series-write";
import { shortId } from "#/lib/short-id";
import { versionTitle } from "#/lib/version-title";
import {
	Alert,
	AlertAction,
	AlertDescription,
	AlertTitle,
} from "#/ui/components/alert";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "#/ui/components/alert-dialog";
import { Button } from "#/ui/components/button";
import { Field, FieldError, FieldLabel } from "#/ui/components/field";
import { Input } from "#/ui/components/input";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "#/ui/components/sheet";
import { Shaped } from "./statistic-value";

type DerivedValueField = "name" | "expression";

interface Base {
	version: Network["version_id"];
	derivedValues: DerivedValue[];
}

interface PanelContext {
	runId: string | undefined;
	isLive: boolean | undefined;
}

export function CustomStatisticPanel({
	network,
	editing,
	open,
	onOpenChange,
	onDelete,
	runId,
	isLive,
}: PanelContext & {
	network: Network;
	editing?: DerivedValue;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onDelete: (name: string) => Promise<unknown>;
}) {
	const [submitting, setSubmitting] = useState(false);
	const [confirming, setConfirming] = useState(false);
	const [changed, setChanged] = useState(false);
	const [discarding, setDiscarding] = useState(false);

	const requestClose = () => {
		if (changed) {
			setDiscarding(true);
		} else {
			onOpenChange(false);
		}
	};

	return (
		<Sheet
			open={open}
			onOpenChange={(next) => {
				if (next) {
					onOpenChange(next);
				} else if (!submitting) {
					requestClose();
				}
			}}
		>
			<SheetContent
				className="gap-0 data-[side=right]:sm:max-w-xl"
				initialFocus={() =>
					document.getElementById(
						editing === undefined
							? "derived-value-name"
							: "derived-value-expression",
					)
				}
			>
				{open && (
					<CustomStatisticForm
						network={network}
						editing={editing}
						runId={runId}
						isLive={isLive}
						onSubmittingChange={setSubmitting}
						onChangedChange={setChanged}
						onCancel={requestClose}
						onDone={() => onOpenChange(false)}
						onDelete={
							editing === undefined ? undefined : () => setConfirming(true)
						}
					/>
				)}
				<DeleteListedDialog
					network={network}
					name={confirming ? editing?.name : undefined}
					noun="custom statistic"
					write={(name) => {
						onOpenChange(false);
						return onDelete(name);
					}}
					onClose={() => setConfirming(false)}
				/>
				<AlertDialog open={discarding} onOpenChange={setDiscarding}>
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>Discard changes?</AlertDialogTitle>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel>Keep editing</AlertDialogCancel>
							<AlertDialogAction
								variant="destructive"
								onClick={() => onOpenChange(false)}
							>
								Discard
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>
			</SheetContent>
		</Sheet>
	);
}

function CustomStatisticForm({
	network,
	editing,
	runId,
	isLive,
	onSubmittingChange,
	onChangedChange,
	onCancel,
	onDone,
	onDelete,
}: PanelContext & {
	network: Network;
	editing: DerivedValue | undefined;
	onSubmittingChange: (submitting: boolean) => void;
	onChangedChange: (changed: boolean) => void;
	onCancel: () => void;
	onDone: () => void;
	onDelete: (() => void) | undefined;
}) {
	const queryClient = useQueryClient();
	const { project, name: networkName } = network;
	const [base, setBase] = useState<Base>({
		version: network.version_id,
		derivedValues: network.derived_values ?? [],
	});
	const [stale, setStale] = useState(false);
	const [reloadError, setReloadError] = useState<string | undefined>(undefined);
	const { refusal, reset, show, clear } = useRefusal<DerivedValueField>();
	const [refused, setRefused] = useState<Refused | undefined>(undefined);
	const [cursor, setCursor] = useState(0);
	const readingId = useId();
	const write = useWriteNetworkDerivedValues({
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
				derivedValues: fresh.derived_values ?? [],
			});
			setStale(false);
		} catch (error) {
			setReloadError(
				readProblem(error)?.detail ?? `Could not reload ${networkName}.`,
			);
		}
	};

	const otherNames = base.derivedValues
		.map(({ name }) => name)
		.filter((name) => name !== editing?.name);

	const form = useAppForm({
		defaultValues: {
			name:
				editing?.name ??
				nextNewName(
					"New statistic",
					base.derivedValues.map(({ name }) => name),
				),
			unit: editing?.unit ?? "",
			description: editing?.description ?? "",
			expression: editing?.expression ?? "",
		},
		onSubmit: async ({ value }) => {
			reset();
			setRefused(undefined);
			const next: DerivedValue = {
				name: value.name.trim(),
				expression: value.expression,
				unit: value.unit.trim(),
				description: value.description.trim(),
			};
			const at =
				editing === undefined
					? base.derivedValues.length
					: base.derivedValues.findIndex(({ name }) => name === editing.name);
			if (at < 0) {
				show({
					fields: {},
					form: `${editing?.name} is no longer in ${networkName}. Close this and start again.`,
				});
				return;
			}
			const derivedValues = base.derivedValues.slice();
			derivedValues[at] = next;
			onSubmittingChange(true);
			try {
				let written: NetworkVersion;
				try {
					written = await write.mutateAsync({
						project,
						name: networkName,
						data: {
							derived_values: derivedValues,
							title: versionTitle(
								editing === undefined ? "Add" : "Edit",
								"custom statistic",
								next.name,
							),
						},
					});
				} catch (error) {
					const problem = readProblem(error);
					if (
						problem !== undefined &&
						problemSlug(problem) === "precondition-failed"
					) {
						setStale(true);
						return;
					}
					const failing = problem?.errors?.find(
						({ location }) =>
							location === `body.derived_values.${at}.expression`,
					);
					if (failing?.position !== undefined) {
						setRefused({
							expression: value.expression,
							position: failing.position,
							end: failing.end ?? null,
						});
					}
					const located = mapProblem(error, [
						`derived_values.${at}.name`,
						`derived_values.${at}.expression`,
						"derived_values",
					]);
					const elsewhere = problem?.errors
						?.map(({ location, message }) => ({
							index: /^body\.derived_values\.(\d+)\./.exec(location)?.[1],
							message,
						}))
						.find(
							({ index, message }) =>
								index !== undefined &&
								Number(index) !== at &&
								message === located.form,
						);
					const owner =
						elsewhere?.index === undefined
							? undefined
							: base.derivedValues[Number(elsewhere.index)];
					show({
						fields: {
							name:
								located.fields[`derived_values.${at}.name`] ??
								located.fields.derived_values,
							expression: located.fields[`derived_values.${at}.expression`],
						},
						form:
							owner === undefined
								? located.form
								: `${owner.name}: ${located.form}`,
					});
					return;
				}
				await followVersion(project, networkName, base.version, written);
				await settle(queryClient, network);
				toast.success(`Saved custom statistic ${next.name}.`);
				onDone();
			} finally {
				onSubmittingChange(false);
			}
		},
	});

	const vocabulary = useQuery(
		getGetFrameworkConstraintVocabularyQueryOptions(network.framework),
	);
	const name = useStore(form.store, (state) => state.values.name);
	const expression = useStore(form.store, (state) => state.values.expression);
	const unit = useStore(form.store, (state) => state.values.unit);
	const changed = expression !== (editing?.expression ?? "");
	useEffect(() => onChangedChange(changed), [changed, onChangedChange]);
	const at =
		editing === undefined
			? base.derivedValues.length
			: base.derivedValues.findIndex(({ name }) => name === editing.name);
	const draft = useMemo(() => ({ name, expression }), [name, expression]);
	const checking = useDebounced(draft);
	const sent = useMemo(
		() => (at < 0 ? [] : draftList(base.derivedValues, at, checking)),
		[base.derivedValues, at, checking],
	);
	const settledRefusal = useMemo(
		() =>
			checking.expression.trim() === ""
				? undefined
				: syntaxRefusal(checking.expression, "derived"),
		[checking.expression],
	);
	const check = useQuery({
		...derivedValueCheckQueryOptions(network, sent),
		enabled:
			at >= 0 &&
			checking.expression.trim() !== "" &&
			settledRefusal === undefined,
	});
	const checked =
		checking.expression === expression &&
		!check.isPlaceholderData &&
		check.isSuccess
			? check.data.derived_values[at]
			: undefined;
	const [previewed, setPreviewed] = useState<string | undefined>(undefined);
	const live = isLive === true;
	const wanted = live ? checking.expression : previewed;
	const calculation = useQuery({
		queryKey: [
			...getCalculateRunDerivedValuesMutationKey(),
			runId,
			network.version_id,
			wanted,
		],
		queryFn: ({ signal }) => {
			return calculateRunDerivedValues(
				runId ?? "",
				{ derived_values: [{ name: "Draft", expression: wanted ?? "" }] },
				{ signal },
			);
		},
		placeholderData: keepPreviousData,
		enabled:
			wanted !== undefined &&
			wanted.trim() !== "" &&
			syntaxRefusal(wanted, "derived") === undefined,
	});
	const current = wanted === expression;
	const calculated =
		current && !calculation.isPlaceholderData && calculation.isSuccess
			? calculation.data.derived_values[0]
			: undefined;
	const problems = useExpressionProblems({
		network,
		mode: "derived",
		vocabulary: vocabulary.data?.quantities ?? [],
		expression,
		cursor,
		refused,
		problems: checked?.problems,
		evaluation: calculated?.problem,
	});

	return (
		<form
			noValidate
			onSubmit={(event) => {
				event.preventDefault();
				void form.handleSubmit();
			}}
			className="flex min-h-0 flex-1 flex-col"
		>
			<SheetHeader className="border-b">
				<SheetTitle>
					{editing === undefined
						? "Add custom statistic"
						: "Edit custom statistic"}
				</SheetTitle>
				<SheetDescription>
					Saves {networkName} as a new version holding every custom statistic,
					keeping its results.
				</SheetDescription>
			</SheetHeader>
			<div className="grid min-h-0 flex-1 content-start gap-4 overflow-y-auto p-4">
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
							nameRefusal(value, otherNames, "custom statistic", (name) =>
								name.trim() === "" ? "Enter a name" : undefined,
							),
					}}
				>
					{(field) => {
						const message = shownError(refusal.fields.name, field.state.meta);
						return (
							<Field data-invalid={message !== undefined}>
								<FieldLabel htmlFor="derived-value-name">Name</FieldLabel>
								<MessageInput
									id="derived-value-name"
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
				<div className="grid gap-4 sm:grid-cols-[10rem_1fr]">
					<form.Field name="unit">
						{(field) => (
							<Field>
								<FieldLabel htmlFor="derived-value-unit">
									Unit (optional)
								</FieldLabel>
								<Input
									id="derived-value-unit"
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
							</Field>
						)}
					</form.Field>
					<form.Field name="description">
						{(field) => (
							<Field>
								<FieldLabel htmlFor="derived-value-description">
									Description (optional)
								</FieldLabel>
								<Input
									id="derived-value-description"
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
							</Field>
						)}
					</form.Field>
				</div>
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
								<FieldLabel htmlFor="derived-value-expression">
									Expression
								</FieldLabel>
								<FieldControl error={message ?? problems.error} place="top-end">
									<ConstraintEditor
										id="derived-value-expression"
										framework={network.framework}
										network={network}
										mode="derived"
										vocabulary={vocabulary.data?.quantities ?? []}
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
								<ExpressionReference
									network={network}
									mode="derived"
									text={field.state.value}
									cursor={cursor}
									id={readingId}
									problem={problems.atCursor}
								/>
							</Field>
						);
					}}
				</form.Field>
				<DraftValue
					runId={runId}
					expression={expression}
					unit={unit.trim()}
					live={live}
					current={current}
					calculation={calculation}
					calculated={calculated}
					timesteps={calculation.data?.timesteps ?? []}
					onPreview={() => setPreviewed(expression)}
				/>
			</div>
			<form.Subscribe selector={(state) => state.isSubmitting}>
				{(submitting) => (
					<SheetFooter className="flex-row border-t">
						{onDelete !== undefined && (
							<Button
								type="button"
								variant="outline"
								className="me-auto"
								disabled={submitting}
								onClick={onDelete}
							>
								Delete
							</Button>
						)}
						<Button
							type="button"
							variant="outline"
							disabled={submitting}
							onClick={onCancel}
						>
							Cancel
						</Button>
						<Button type="submit" disabled={submitting}>
							{submitting ? "Saving…" : "Save"}
						</Button>
					</SheetFooter>
				)}
			</form.Subscribe>
		</form>
	);
}

function DraftValue({
	runId,
	expression,
	unit,
	live,
	current,
	calculation,
	calculated,
	timesteps,
	onPreview,
}: {
	runId: string | undefined;
	expression: string;
	unit: string;
	live: boolean;
	current: boolean;
	calculation: Pick<
		ReturnType<typeof useQuery<DerivedValueResults>>,
		"error" | "isFetching"
	>;
	calculated: DerivedValueResult | undefined;
	timesteps: readonly string[];
	onPreview: () => void;
}) {
	const value = calculated?.value ?? null;
	let body: ReactNode;
	if (runId === undefined) {
		body = <p className="text-muted-foreground text-sm">No run yet.</p>;
	} else if (expression.trim() === "") {
		body = <p className="text-muted-foreground">—</p>;
	} else if (!current && !live) {
		body = (
			<div>
				<Button type="button" variant="outline" size="sm" onClick={onPreview}>
					Preview
				</Button>
			</div>
		);
	} else if (calculation.error !== null && current) {
		body = (
			<p className="text-muted-foreground text-sm">
				{readProblem(calculation.error)?.detail ??
					"Could not work out the value."}
			</p>
		);
	} else if (value !== null) {
		body = (
			<Shaped name="Value" unit={unit} value={value} timesteps={timesteps} />
		);
	} else if (calculation.isFetching || !current) {
		body = <p className="text-muted-foreground text-sm">Working out…</p>;
	} else {
		body = <p className="text-muted-foreground">—</p>;
	}
	return (
		<section
			aria-label="Value"
			aria-busy={calculation.isFetching}
			className="grid gap-2 rounded-lg bg-muted p-3"
		>
			{runId !== undefined && (
				<p className="text-muted-foreground text-xs">Run {shortId(runId)}</p>
			)}
			{body}
		</section>
	);
}
