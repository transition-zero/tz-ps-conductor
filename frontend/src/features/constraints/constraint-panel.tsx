import { useLingui } from "@lingui/react/macro";
import { useForm, useStore } from "@tanstack/react-form";
import type {
	ComponentDraft,
	Constraint,
} from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { BOXED } from "@/features/component-panel/constants";
import { PanelHeader } from "@/features/component-panel/panel-header";
import { PanelRow } from "@/features/component-panel/panel-row";
import {
	constraintNameProblem,
	constraintNameTaken,
	descriptionProblem,
	sameDescription,
	trimName,
} from "@/features/constraints/constraint-draft";
import {
	ExpressionEditor,
	type ExpressionNetwork,
} from "@/features/expressions/expression-editor";
import { networkPreview } from "@/features/expressions/preview";
import { useConstraintCheck } from "@/features/expressions/use-constraint-check";
import { Button } from "@/ui/button";
import { InputGroup, InputGroupInput } from "@/ui/input-group";
import { ScrollArea } from "@/ui/scroll-area";
import { Textarea } from "@/ui/textarea";

/** What an editable panel checks the constraint against, and where Apply writes it. */
export interface ConstraintPanelEditing {
	kind: "edit" | "add";
	// The list the draft leaves; the constraint is checked at `at` in it.
	list: readonly Constraint[];
	at: number;
	// The names the constraint may not take.
	taken: readonly string[];
	draft: ComponentDraft | undefined;
	// `changed` holds only the fields the panel changed from what it opened with.
	onApply: (constraint: Constraint, changed: Partial<Constraint>) => void;
}

export function ConstraintPanel({
	network,
	constraint,
	headingId,
	onClose,
	editing,
	readOnlyBecause,
}: {
	network: ExpressionNetwork;
	constraint: Constraint;
	headingId: string;
	onClose: () => void;
	// Absent on an earlier version, which reads the constraint only.
	editing?: ConstraintPanelEditing;
	// Why a constraint of the current version is read only, shown above its fields.
	readOnlyBecause?: string;
}) {
	return editing === undefined ? (
		<ReadPanel
			network={network}
			constraint={constraint}
			headingId={headingId}
			onClose={onClose}
			because={readOnlyBecause}
		/>
	) : (
		<EditPanel
			network={network}
			constraint={constraint}
			headingId={headingId}
			onClose={onClose}
			editing={editing}
		/>
	);
}

function ReadPanel({
	network,
	constraint,
	headingId,
	onClose,
	because,
}: {
	network: ExpressionNetwork;
	constraint: Constraint;
	headingId: string;
	onClose: () => void;
	because?: string;
}) {
	const { t } = useLingui();
	const ids = useId();
	const expression = useRef<HTMLTextAreaElement>(null);
	useEffect(() => expression.current?.focus(), []);
	return (
		<>
			<PanelHeader
				glyph="custom_constraint"
				title={constraint.name}
				headingId={headingId}
				onClose={onClose}
			/>
			<ScrollArea className="min-h-0 flex-1">
				<div className="flex flex-col gap-4 px-4 pt-5 pb-20">
					{because !== undefined && (
						<p role="note" className="text-muted-foreground text-sm">
							{because}
						</p>
					)}
					<PanelRow id={`${ids}-name`} label={t`Name`} required>
						<InputGroup className={BOXED}>
							<InputGroupInput
								id={`${ids}-name`}
								value={constraint.name}
								readOnly
								className="px-3"
							/>
						</InputGroup>
					</PanelRow>
					<ExpressionEditor
						ref={expression}
						network={network}
						mode="constraint"
						label={t`Expression`}
						required
						value={constraint.expression}
						readOnly
					/>
					<PanelRow id={`${ids}-description`} label={t`Description`}>
						<Textarea
							id={`${ids}-description`}
							value={constraint.description ?? ""}
							readOnly
							className="min-h-11.5 rounded-lg px-3 py-3"
						/>
					</PanelRow>
				</div>
			</ScrollArea>
		</>
	);
}

function EditPanel({
	network,
	constraint,
	headingId,
	onClose,
	editing,
}: {
	network: ExpressionNetwork;
	constraint: Constraint;
	headingId: string;
	onClose: () => void;
	editing: ConstraintPanelEditing;
}) {
	const { t } = useLingui();
	const ids = useId();
	const { kind, list, at, taken, draft, onApply } = editing;
	// What the panel opened with, which a later change to the row does not move.
	const [start] = useState(() => ({
		name: constraint.name,
		expression: constraint.expression,
		description: constraint.description ?? "",
	}));
	const form = useForm({
		defaultValues: start,
		onSubmit: ({ value }) => {
			const name = trimName(value.name);
			onApply(
				{
					name,
					expression: value.expression,
					...(value.description.trim() === ""
						? {}
						: { description: value.description }),
				},
				{
					...(name !== start.name && { name }),
					...(value.expression !== start.expression && {
						expression: value.expression,
					}),
					...(!sameDescription(value.description, start.description) && {
						description: value.description,
					}),
				},
			);
			onClose();
		},
	});
	const nameBox = useRef<HTMLInputElement>(null);
	const expressionBox = useRef<HTMLTextAreaElement>(null);
	useEffect(() => {
		(start.name === "" ? nameBox : expressionBox).current?.focus();
	}, [start.name]);
	const values = useStore(form.store, (state) => state.values);
	const own = kind === "edit" ? constraint.name : undefined;
	const held = constraintNameTaken(values.name, own, taken);
	const nameError =
		constraintNameProblem(values.name) ??
		(held === undefined ? undefined : t`${held} is already in use.`);
	const check = useConstraintCheck({
		network,
		constraints: list,
		at,
		expression: values.expression,
		draft,
	});
	const preview = useMemo(
		() => networkPreview(network, "constraint", draft),
		[network, draft],
	);
	const errors = check.problems?.some(
		(problem) => problem.severity === "error",
	);
	// Shown once the name is left or Apply tried, as the component panel shows its own.
	const [attempted, setAttempted] = useState(false);
	const nameBlurred = useStore(
		form.store,
		(state) => state.fieldMeta.name?.isBlurred ?? false,
	);
	const shownNameError =
		attempted || nameBlurred || values.name !== constraint.name
			? nameError
			: undefined;
	const descriptionError = descriptionProblem(values.description);
	const ready =
		nameError === undefined &&
		descriptionError === undefined &&
		values.expression.trim() !== "" &&
		check.problems !== undefined &&
		check.failure === undefined &&
		!errors;
	return (
		<form
			noValidate
			className="flex min-h-0 flex-1 flex-col"
			onSubmit={(event) => {
				event.preventDefault();
				setAttempted(true);
				if (ready) void form.handleSubmit();
			}}
			// Taken on the way down, before the expression editor takes Enter for a newline.
			onKeyDownCapture={(event) => {
				if (
					event.key !== "Enter" ||
					!(event.metaKey || event.ctrlKey) ||
					event.nativeEvent.isComposing ||
					// WebKit's Enter that confirms a composition.
					event.nativeEvent.keyCode === 229
				)
					return;
				event.preventDefault();
				event.stopPropagation();
				if (ready && !event.repeat) event.currentTarget.requestSubmit();
			}}
		>
			<PanelHeader
				glyph="custom_constraint"
				title={
					kind === "edit"
						? t`Edit ${constraint.name}`
						: t`New custom constraint`
				}
				headingId={headingId}
				onClose={onClose}
			/>
			<ScrollArea className="min-h-0 flex-1">
				<div className="flex flex-col gap-4 px-4 pt-5 pb-6">
					<form.Field name="name">
						{(field) => (
							<PanelRow
								id={`${ids}-name`}
								label={t`Name`}
								required
								error={shownNameError}
							>
								<InputGroup className={BOXED}>
									<InputGroupInput
										ref={nameBox}
										id={`${ids}-name`}
										value={field.state.value}
										aria-invalid={shownNameError !== undefined}
										onBlur={field.handleBlur}
										onChange={(event) => field.handleChange(event.target.value)}
										className="px-3"
									/>
								</InputGroup>
							</PanelRow>
						)}
					</form.Field>
					<form.Field name="expression">
						{(field) => (
							<ExpressionEditor
								ref={expressionBox}
								network={network}
								mode="constraint"
								label={t`Expression`}
								required
								value={field.state.value}
								onChange={field.handleChange}
								onBlur={field.handleBlur}
								check={check}
								preview={preview}
							/>
						)}
					</form.Field>
					<form.Field name="description">
						{(field) => (
							<PanelRow
								id={`${ids}-description`}
								label={t`Description`}
								error={descriptionError}
							>
								<Textarea
									id={`${ids}-description`}
									aria-invalid={descriptionError !== undefined}
									value={field.state.value}
									onBlur={field.handleBlur}
									onChange={(event) => field.handleChange(event.target.value)}
									className="min-h-11.5 rounded-lg px-3 py-3"
								/>
							</PanelRow>
						)}
					</form.Field>
				</div>
			</ScrollArea>
			<div className="flex shrink-0 justify-end gap-2 border-t px-5 py-3">
				<Button type="button" variant="outline" size="lg" onClick={onClose}>
					{t`Cancel`}
				</Button>
				<Button
					type="submit"
					size="lg"
					disabled={!ready}
					aria-keyshortcuts="Control+Enter Meta+Enter"
				>
					{t`Apply to draft`}
				</Button>
			</div>
		</form>
	);
}
