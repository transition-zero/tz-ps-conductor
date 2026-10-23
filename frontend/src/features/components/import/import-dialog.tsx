import { WarningIcon } from "@phosphor-icons/react";
import { useStore } from "@tanstack/react-form";
import { type RefObject, useMemo, useRef } from "react";
import { toast } from "sonner";
import { useAppForm } from "#/features/forms/app-form";
import { FieldMessage } from "#/features/forms/field-message";
import { formatCount } from "#/lib/format-number";
import type { ComponentTypeDescription } from "#/sdk/generated/model/componentTypeDescription";
import { Alert, AlertDescription, AlertTitle } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "#/ui/components/dialog";
import { Field, FieldLabel } from "#/ui/components/field";
import { FileDropZone } from "#/ui/components/file-drop-zone";
import { Label } from "#/ui/components/label";
import { RadioGroup, RadioGroupItem } from "#/ui/components/radio-group";
import { type FileDrop, useFileDrop } from "#/ui/hooks/use-file-drop";
import type { DraftRow } from "../draft/draft";
import { readDraft, updateDraft, writeDraft } from "../draft/store";
import type { TypeSeries } from "../grid/grid-fields";
import { singular, typeLabel } from "../type-label";
import { applyImport } from "./apply-import";
import {
	type ExistingChoice,
	type ImportPlan,
	type PlannedRow,
	planImport,
	type RowState,
} from "./plan-import";
import { type ComponentFileRead, readComponents } from "./read-components";

const MAX_ROWS = 5000;

const MAX_BYTES = 5_000_000;

const ACCEPT = [".csv", ".json"];

export interface ImportScope {
	project: string;
	network: string;
	base: string;
	type: string;
	description: ComponentTypeDescription;
	rows: readonly DraftRow[];
	series: TypeSeries;
}

interface ImportValues {
	file: File | undefined;
	read: ComponentFileRead | undefined;
	choice: ExistingChoice;
}

const CHOICES: { choice: ExistingChoice; label: string; note: string }[] = [
	{
		choice: "update",
		label: "Update existing",
		note: "The file's values are written over theirs; a column it leaves out or an empty cell keeps what they hold.",
	},
	{
		choice: "skip",
		label: "Skip existing",
		note: "Only new names are added.",
	},
	{
		choice: "rename",
		label: "Rename",
		note: "A row is added as a new component under the next free name.",
	},
];

const isChoice = (value: unknown): value is ExistingChoice =>
	CHOICES.some(({ choice }) => choice === value);

function fileProblem(file: File): string | undefined {
	const lower = file.name.toLowerCase();
	if (!ACCEPT.some((extension) => lower.endsWith(extension))) {
		return "Choose a .csv or .json file.";
	}
	return file.size > MAX_BYTES
		? "The file is over 5 MB, the most an import takes."
		: undefined;
}

async function readFile(file: File): Promise<ComponentFileRead> {
	let text: string;
	try {
		text = await file.text();
	} catch {
		return { problem: "Could not read the file. Choose it again." };
	}
	const read = readComponents(
		text,
		file.name.toLowerCase().endsWith(".json") ? "json" : "csv",
	);
	return "problem" in read || read.rows.length <= MAX_ROWS
		? read
		: {
				problem: `The file holds ${formatCount(read.rows.length)} rows; an import takes at most ${formatCount(MAX_ROWS)}.`,
			};
}

function counted(plan: ImportPlan): Record<RowState, number> {
	const counts = { new: 0, changed: 0, unchanged: 0, skipped: 0, refused: 0 };
	for (const { state } of plan.rows) {
		counts[state] += 1;
	}
	return counts;
}

const capitalised = (text: string) =>
	text.charAt(0).toUpperCase() + text.slice(1);

function verbs(added: number, updated: number, add: string, update: string) {
	return [
		...(added > 0 ? [`${add} ${formatCount(added)}`] : []),
		...(updated > 0 ? [`${update} ${formatCount(updated)}`] : []),
	].join(" and ");
}

function applyLabel(counts: Record<RowState, number>): string {
	const doing = verbs(counts.new, counts.changed, "add", "update");
	const label = doing === "" ? "Nothing to import" : capitalised(doing);
	return counts.refused === 0
		? label
		: `${label}, leaving out ${formatCount(counts.refused)} refused`;
}

export function ImportComponentsDialog({
	open,
	onOpenChange,
	...scope
}: ImportScope & {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const receive = useRef<((drop: FileDrop) => void) | undefined>(undefined);
	const drop = useFileDrop((dropped) => receive.current?.(dropped));

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				className="sm:max-w-xl sm:has-[[data-wide]]:max-w-4xl"
				{...drop.targetProps}
			>
				{open && (
					<ImportForm
						{...scope}
						over={drop.over}
						receive={receive}
						onDone={() => onOpenChange(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

function ImportForm({
	project,
	network,
	base,
	type,
	description,
	rows,
	series,
	over,
	receive,
	onDone,
}: ImportScope & {
	over: boolean;
	receive: RefObject<((drop: FileDrop) => void) | undefined>;
	onDone: () => void;
}) {
	const componentType = description.component_type;
	const defaultValues: ImportValues = {
		file: undefined,
		read: undefined,
		choice: "update",
	};
	const form = useAppForm({
		defaultValues,
		onSubmit: ({ value }) => {
			const planned =
				value.read === undefined || "problem" in value.read
					? undefined
					: planImport(value.read, { description, rows, series }, value.choice);
			if (planned === undefined || "problem" in planned) {
				return;
			}
			const counts = counted(planned);
			if (counts.new + counts.changed === 0) {
				return;
			}
			const before = readDraft(project, network);
			updateDraft(project, network, base, (draft) =>
				applyImport(draft, type, planned.rows),
			);
			const after = readDraft(project, network);
			const total = counts.new + counts.changed;
			toast.success(
				`${capitalised(verbs(counts.new, counts.changed, "added", "updated"))} ${
					total === 1 ? singular(componentType) : typeLabel(type)
				} in your draft.`,
				{
					action: {
						label: "Undo import",
						onClick: () => {
							if (readDraft(project, network) !== after) {
								toast.error(
									"Your draft changed after the import, so it was not undone.",
								);
								return;
							}
							writeDraft(project, network, before);
						},
					},
				},
			);
			onDone();
		},
	});

	const load = (file: File | undefined, problem?: string) => {
		form.setFieldValue("file", file);
		const refused = problem ?? (file && fileProblem(file));
		form.setFieldValue(
			"read",
			refused === undefined ? undefined : { problem: refused },
		);
		if (file === undefined || refused !== undefined) {
			return;
		}
		void readFile(file).then((read) => {
			if (form.getFieldValue("file") === file) {
				form.setFieldValue("read", read);
			}
		});
	};
	receive.current = ({ files, entries }) => {
		const [file] = files;
		if (files.length !== 1 || entries.some((entry) => entry.isDirectory)) {
			load(undefined, "Drop one file at a time.");
		} else {
			load(file);
		}
	};

	const { file, read, choice } = useStore(form.store, (state) => state.values);
	const plan = useMemo(
		() =>
			read === undefined || "problem" in read
				? read
				: planImport(read, { description, rows, series }, choice),
		[read, description, rows, series, choice],
	);
	const problem =
		plan !== undefined && "problem" in plan ? plan.problem : undefined;
	const planned = plan !== undefined && "rows" in plan ? plan : undefined;
	const counts = planned && counted(planned);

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
				<DialogTitle>Import {typeLabel(type)}</DialogTitle>
				<DialogDescription>
					Rows from a CSV or JSON file go into your draft, one{" "}
					{singular(componentType)} a row, matched by name. Nothing is saved
					until you save the draft.
				</DialogDescription>
			</DialogHeader>
			<div
				data-wide={planned !== undefined || undefined}
				className={
					planned === undefined
						? "grid gap-4"
						: "grid items-start gap-x-6 gap-y-4 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]"
				}
			>
				<div className="grid gap-4">
					<Field data-invalid={problem !== undefined}>
						<FieldLabel htmlFor="import-components-file">File</FieldLabel>
						<FileDropZone
							id="import-components-file"
							accept={ACCEPT}
							file={file}
							over={over}
							invalid={problem !== undefined}
							labels={{ overHint: "Drop anywhere on this dialog." }}
							onFiles={(files) => load(files[0])}
						/>
						<FieldMessage
							error={problem}
							description={`A name column, then a column per field, headed by its attribute name as an export writes it. At most ${formatCount(MAX_ROWS)} rows and 5 MB.`}
						/>
					</Field>
					{planned !== undefined && counts !== undefined && (
						<>
							<p role="status" className="text-sm">
								{(Object.keys(counts) as RowState[])
									.filter((state) => counts[state] > 0)
									.map((state) => `${formatCount(counts[state])} ${state}`)
									.join(" · ")}
							</p>
							{planned.warnings.length > 0 && (
								<Alert>
									<WarningIcon />
									<AlertTitle>Some columns are not imported</AlertTitle>
									<AlertDescription>
										{planned.warnings.map((warning) => (
											<p key={warning}>{warning}</p>
										))}
									</AlertDescription>
								</Alert>
							)}
							<ExistingChoices
								choice={choice}
								onChange={(next) => form.setFieldValue("choice", next)}
							/>
						</>
					)}
				</div>
				{planned !== undefined && <ReviewTable rows={planned.rows} />}
			</div>
			<DialogFooter>
				<Button type="button" variant="outline" onClick={onDone}>
					Cancel
				</Button>
				<Button
					type="submit"
					disabled={counts === undefined || counts.new + counts.changed === 0}
				>
					{counts === undefined ? "Import" : applyLabel(counts)}
				</Button>
			</DialogFooter>
		</form>
	);
}

function ExistingChoices({
	choice,
	onChange,
}: {
	choice: ExistingChoice;
	onChange: (choice: ExistingChoice) => void;
}) {
	return (
		<div className="grid gap-2">
			<p id="import-existing-label" className="font-medium text-sm">
				A name that already exists
			</p>
			<RadioGroup
				aria-labelledby="import-existing-label"
				value={choice}
				onValueChange={(value) => {
					if (isChoice(value)) {
						onChange(value);
					}
				}}
			>
				{CHOICES.map(({ choice: value, label, note }) => (
					<div key={value} className="flex flex-col gap-0.5">
						<Label htmlFor={`import-existing-${value}`} className="font-normal">
							<RadioGroupItem id={`import-existing-${value}`} value={value} />
							{label}
						</Label>
						<p className="ps-6 text-muted-foreground text-xs">{note}</p>
					</div>
				))}
			</RadioGroup>
		</div>
	);
}

const STATE_CLASSES: Record<RowState, string> = {
	new: "text-success",
	changed: "",
	unchanged: "text-muted-foreground",
	skipped: "text-muted-foreground",
	refused: "text-destructive",
};

function notesOf({ state, name, fileName, values }: PlannedRow): string[] {
	if (state === "refused") {
		return [];
	}
	return [
		...(name === fileName ? [] : [`Imported as ${name}.`]),
		...(state === "changed" ? [Object.keys(values).join(", ")] : []),
	];
}

function ReviewTable({ rows }: { rows: readonly PlannedRow[] }) {
	return (
		<section
			aria-label="Import review"
			// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must take focus to scroll by keyboard.
			tabIndex={0}
			className="max-h-[28rem] overflow-auto rounded-lg border"
		>
			<table aria-label="Rows" className="w-full text-sm">
				<thead className="sticky top-0 bg-muted text-muted-foreground text-xs">
					<tr>
						<th className="px-3 py-1.5 text-end font-medium">Row</th>
						<th className="px-3 py-1.5 text-start font-medium">Name</th>
						<th className="px-3 py-1.5 text-start font-medium">Result</th>
						<th className="px-3 py-1.5 text-start font-medium">Details</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((row) => (
						<tr key={row.row} className="border-t align-top">
							<td className="px-3 py-1.5 text-end text-muted-foreground tabular-nums">
								{row.row}
							</td>
							<td className="whitespace-nowrap px-3 py-1.5 font-mono text-xs">
								{row.fileName}
							</td>
							<td className={`px-3 py-1.5 ${STATE_CLASSES[row.state]}`}>
								{row.state}
							</td>
							<td className="px-3 py-1.5">
								{row.problems.map((text) => (
									<p key={text} className="text-destructive">
										{text}
									</p>
								))}
								{row.warnings.map((text) => (
									<p key={text} className="text-warning">
										{text}
									</p>
								))}
								{notesOf(row).map((text) => (
									<p key={text} className="text-muted-foreground">
										{text}
									</p>
								))}
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</section>
	);
}
