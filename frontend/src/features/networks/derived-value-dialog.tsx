import { useStore } from "@tanstack/react-form";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { useAppForm } from "#/features/forms/app-form";
import { FieldControl, MessageInput } from "#/features/forms/field-message";
import { nameRefusal } from "#/features/forms/names";
import { mapProblem, problemSlug, readProblem } from "#/features/forms/problem";
import { shownError, useRefusal } from "#/features/forms/refusal";
import { ifMatch, settle } from "#/features/series/series-write";
import { syntaxRefusal } from "#/lib/expressions/syntax";
import type { DerivedValue } from "#/sdk/generated/model/derivedValue";
import type { Network } from "#/sdk/generated/model/network";
import {
	getGetNetworkQueryOptions,
	useWriteNetworkDerivedValues,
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
import { CheckWarnings } from "./check-warnings";
import {
	derivedValueCheckQueryOptions,
	draftList,
	errorsOf,
	useDebounced,
	warningsOf,
} from "./constraint-check";
import { ConstraintEditor } from "./constraint-editor";
import { ExpressionReference } from "./expression-reference";

type DerivedValueField = "name" | "expression";

interface Base {
	version: Network["version_id"];
	derivedValues: DerivedValue[];
}

interface Refused {
	expression: string;
	position: number;
}

export function DerivedValueDialog({
	network,
	editing,
	open,
	onOpenChange,
}: {
	network: Network;
	editing?: DerivedValue;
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
					<DerivedValueForm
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

function DerivedValueForm({
	network,
	editing,
	onSubmittingChange,
	onDone,
}: {
	network: Network;
	editing: DerivedValue | undefined;
	onSubmittingChange: (submitting: boolean) => void;
	onDone: () => void;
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
			name: editing?.name ?? "",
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
				try {
					await write.mutateAsync({
						project,
						name: networkName,
						data: { derived_values: derivedValues },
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
					const position = problem?.errors?.find(
						({ location }) =>
							location === `body.derived_values.${at}.expression`,
					)?.position;
					if (position !== undefined) {
						setRefused({ expression: value.expression, position });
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
	const syntax =
		checking.expression === expression ? settledRefusal : undefined;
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
					{editing === undefined
						? "Add custom statistic"
						: "Edit custom statistic"}
				</DialogTitle>
				<DialogDescription>
					Saves {networkName} as a new version holding every custom statistic,
					keeping its results.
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
							<FieldControl
								error={message ?? checkError?.message}
								place="top-end"
							>
								<ConstraintEditor
									id="derived-value-expression"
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
									problemAt={underlineAt}
								/>
							</FieldControl>
							<CheckWarnings warnings={warnings} />
							<ExpressionReference
								network={network}
								mode="derived"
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
