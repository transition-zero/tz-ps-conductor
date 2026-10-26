import { WarningCircleIcon } from "@phosphor-icons/react";
import { useState } from "react";
import { useAppForm } from "#/features/forms/app-form";
import { FieldControl } from "#/features/forms/field-message";
import { shownError } from "#/features/forms/refusal";
import { Mono } from "#/features/networks/time-axis-fields";
import { plural } from "#/lib/format-number";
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
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "#/ui/components/select";
import { readValue } from "./csv";
import type { BadCell, CellEdit } from "./series-draft";

// Tab-separated cells, a line per row, as a spreadsheet copies them, written from
// `component` right and down the timestep `rows` (indexes, in the order shown). The
// line break a spreadsheet ends a copy with is not a row; cells past the grid's edge
// are counted in `dropped`.
export function pastedEdits(
	text: string,
	component: string,
	components: readonly string[],
	rows: readonly number[],
): { edits: CellEdit[]; dropped: number } {
	const first = components.indexOf(component);
	const cells = text
		.replace(/\r?\n$/, "")
		.split(/\r?\n/)
		.flatMap((line, row) =>
			line.split("\t").map((cell, column) => ({
				component: components[first + column],
				index: rows[row],
				text: cell,
			})),
		);
	const edits = cells.filter(
		(cell): cell is CellEdit =>
			cell.component !== undefined && cell.index !== undefined,
	);
	return { edits, dropped: cells.length - edits.length };
}

// Fill down copies `value` into the timesteps after `from`; Set range writes it over
// `from` to `to`.
export interface RangeRequest {
	mode: "fill" | "set";
	component: string;
	from: number;
	value: string;
}

export function RangeDialog({
	request,
	components,
	labels,
	onApply,
	onClose,
}: {
	request: RangeRequest | undefined;
	components: readonly string[];
	labels: readonly string[];
	onApply: (edits: CellEdit[]) => void;
	onClose: () => void;
}) {
	return (
		<Dialog
			open={request !== undefined}
			onOpenChange={(open) => !open && onClose()}
		>
			<DialogContent className="sm:max-w-md">
				{request !== undefined && (
					<RangeForm
						request={request}
						components={components}
						labels={labels}
						onApply={(edits) => {
							onApply(edits);
							onClose();
						}}
						onCancel={onClose}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function RangeForm({
	request,
	components,
	labels,
	onApply,
	onCancel,
}: {
	request: RangeRequest;
	components: readonly string[];
	labels: readonly string[];
	onApply: (edits: CellEdit[]) => void;
	onCancel: () => void;
}) {
	const fill = request.mode === "fill";
	const unreadable = fill && readValue(request.value) === undefined;
	const [refused, setRefused] = useState(false);
	const indexOf = (label: string) => labels.indexOf(label.trim());
	const form = useAppForm({
		defaultValues: {
			component: request.component,
			from: labels[request.from] ?? "",
			to: labels.at(-1) ?? "",
			value: request.value,
		},
		onSubmit: ({ value }) => {
			if (unreadable) {
				setRefused(true);
				return;
			}
			const from = indexOf(value.from) + (fill ? 1 : 0);
			const to = indexOf(value.to);
			onApply(
				Array.from({ length: Math.max(0, to - from + 1) }, (_, offset) => ({
					component: value.component,
					index: from + offset,
					text: value.value,
				})),
			);
		},
	});
	const labelProblem = (label: string) =>
		indexOf(label) < 0 ? "Not a timestep of this network." : undefined;
	const orderProblem = (to: string, from: string) => {
		if (fill) {
			return indexOf(to) <= indexOf(from)
				? "Comes at or before the cell it fills from."
				: undefined;
		}
		return indexOf(to) < indexOf(from) ? "Comes before From." : undefined;
	};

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
				<DialogTitle>{fill ? "Fill down" : "Set a range"}</DialogTitle>
				<DialogDescription>
					{fill ? (
						<>
							Copies {request.component}'s <Mono>{request.value}</Mono> at{" "}
							<Mono>{labels[request.from] ?? ""}</Mono> into each timestep after
							it, down to To.
						</>
					) : (
						"Writes one value into each timestep from From to To, both included."
					)}
				</DialogDescription>
			</DialogHeader>
			{!fill && (
				<form.Field name="component">
					{(field) => (
						<Field>
							<FieldLabel htmlFor="series-range-component">Column</FieldLabel>
							<Select
								value={field.state.value}
								onValueChange={(next) =>
									next !== null && field.handleChange(next)
								}
								items={components.map((name) => ({ value: name, label: name }))}
							>
								<SelectTrigger id="series-range-component" className="w-full">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{components.map((name) => (
										<SelectItem key={name} value={name}>
											{name}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</Field>
					)}
				</form.Field>
			)}
			{!fill && (
				<form.Field
					name="from"
					validators={{ onSubmit: ({ value }) => labelProblem(value) }}
				>
					{(field) => (
						<Field data-invalid={field.state.meta.errors.length > 0}>
							<FieldLabel htmlFor="series-range-from">From</FieldLabel>
							<FieldControl error={shownError(undefined, field.state.meta)}>
								<Input
									id="series-range-from"
									className="font-mono"
									value={field.state.value}
									onChange={(event) => field.handleChange(event.target.value)}
								/>
							</FieldControl>
						</Field>
					)}
				</form.Field>
			)}
			<form.Field
				name="to"
				validators={{
					onSubmit: ({ value, fieldApi }) =>
						labelProblem(value) ??
						orderProblem(value, fieldApi.form.getFieldValue("from")),
				}}
			>
				{(field) => (
					<Field data-invalid={field.state.meta.errors.length > 0}>
						<FieldLabel htmlFor="series-range-to">To</FieldLabel>
						<FieldControl error={shownError(undefined, field.state.meta)}>
							<Input
								id="series-range-to"
								className="font-mono"
								value={field.state.value}
								onChange={(event) => field.handleChange(event.target.value)}
							/>
						</FieldControl>
					</Field>
				)}
			</form.Field>
			{refused && (
				<FieldError>Not a number, so it cannot be filled down.</FieldError>
			)}
			{!fill && (
				<form.Field
					name="value"
					validators={{
						onSubmit: ({ value }) =>
							readValue(value) === undefined ? "Not a number." : undefined,
					}}
				>
					{(field) => (
						<Field data-invalid={field.state.meta.errors.length > 0}>
							<FieldLabel htmlFor="series-range-value">Value</FieldLabel>
							<FieldControl error={shownError(undefined, field.state.meta)}>
								<Input
									id="series-range-value"
									value={field.state.value}
									placeholder="A number, NaN or Infinity"
									onChange={(event) => field.handleChange(event.target.value)}
								/>
							</FieldControl>
						</Field>
					)}
				</form.Field>
			)}
			<DialogFooter>
				<Button type="button" variant="outline" onClick={onCancel}>
					Cancel
				</Button>
				<Button type="submit">{fill ? "Fill" : "Set"}</Button>
			</DialogFooter>
		</form>
	);
}

export function CellProblems({
	cells,
	labels,
	elsewhere,
	onGoTo,
}: {
	cells: readonly BadCell[];
	labels: readonly string[];
	// Cells that are not numbers in the draft's other series.
	elsewhere: number;
	onGoTo: (cell: BadCell) => void;
}) {
	const [first] = cells;
	if (first === undefined && elsewhere === 0) {
		return null;
	}
	const count = cells.length + elsewhere;
	return (
		<Alert variant="destructive">
			<WarningCircleIcon weight="fill" />
			<AlertTitle>
				{count === 1
					? "1 cell is not a number"
					: `${plural(count, "cell")} are not numbers`}
			</AlertTitle>
			<AlertDescription>
				{first !== undefined && (
					<>
						{first.component} at <Mono>{labels[first.index] ?? ""}</Mono>: “
						{first.text}”.{" "}
					</>
				)}
				{elsewhere > 0 &&
					`${plural(elsewhere, "cell")} in other series of the draft. `}
				Save stays off until {count === 1 ? "it is" : "they are"} fixed.
			</AlertDescription>
			{first !== undefined && (
				<AlertAction>
					<Button variant="outline" size="sm" onClick={() => onGoTo(first)}>
						Go to
					</Button>
				</AlertAction>
			)}
		</Alert>
	);
}
