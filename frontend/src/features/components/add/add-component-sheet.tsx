import { type FormEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { formatCount } from "#/lib/format-number";
import type { FieldDescription } from "#/sdk/generated/model/fieldDescription";
import { Button } from "#/ui/components/button";
import { FieldGroup } from "#/ui/components/field";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetFooter,
	SheetHeader,
	SheetTitle,
} from "#/ui/components/sheet";
import {
	createComponent,
	type Draft,
	type DraftRow,
	editField,
	type IncomingField,
	renameComponent,
	sameValue,
} from "../draft/draft";
import {
	draftRevision,
	readDraft,
	updateDraft,
	writeDraft,
} from "../draft/store";
import { useComponentsEditor } from "../editor-context";
import { type FieldHelper, helpersFor } from "../field-helper";
import {
	nameProblem,
	namesInUse,
	nextFreeName,
	parseValue,
} from "../grid/values";
import { expandColumnar } from "../import/read-components";
import type { NetworkScope, ReferenceTarget } from "../reference-command";
import { singular, typeLabel } from "../type-label";
import { MOST_NAMES, type NameEntry, NamesField } from "./names-field";
import { constraintAdvisories, type Messages } from "./sense-warning";
import { HeldNote, SheetField, SheetSection } from "./sheet-field";

export interface AddComponentProps {
	scope: NetworkScope;
	baseVersion: string;
	type: string;
	componentType: string;
	fields: readonly FieldDescription[];
	shownColumns: ReadonlySet<string>;
	rows: readonly DraftRow[];
	targetsOf: (field: FieldDescription) => ReferenceTarget[];
	incoming: readonly IncomingField[];
	helpers: readonly FieldHelper[];
	source?: SheetSource;
}

// `row` is as the draft shows it; `series` names the fields it holds a series for,
// which a component body cannot carry.
export interface SheetSource {
	mode: "duplicate" | "edit";
	row: DraftRow;
	series: readonly string[];
}

type Texts = Readonly<Record<string, string>>;

function withMessage(
	messages: Messages,
	field: string,
	message: string | undefined,
): Messages {
	const { [field]: _, ...rest } = messages;
	return message === undefined ? rest : { ...rest, [field]: message };
}

// A series-only field takes no single value, so a form cannot set it.
const offered = (field: FieldDescription) =>
	field.series_support !== "required";

const isCurve = (value: unknown) => typeof value === "object" && value !== null;

const spliced = <T,>(
	items: readonly T[],
	start: number,
	removed: number,
	added: readonly T[] = [],
): T[] => [...items.slice(0, start), ...added, ...items.slice(start + removed)];

// G1 gives G2 and G09 gives G10; a name with no number at its end gives `<name> 2`.
function nameAfter(
	above: string,
	taken: ReadonlySet<string>,
	base: string,
): string {
	const numbered = /^(.*?)(\d+)$/.exec(above);
	if (numbered === null) {
		return nextFreeName(above === "" ? base : above, taken);
	}
	const [, prefix = "", digits = ""] = numbered;
	for (let next = BigInt(digits) + 1n; ; next++) {
		const name = `${prefix}${String(next).padStart(digits.length, "0")}`;
		if (!taken.has(name)) {
			return name;
		}
	}
}

const LISTED = new Intl.ListFormat("en-GB", { type: "conjunction" });
const MOST_LISTED = 5;

function listNames(names: readonly string[]): string {
	const named = names.filter((name) => name !== "");
	return LISTED.format(
		named.length <= MOST_LISTED
			? named
			: [
					...named.slice(0, MOST_LISTED - 1),
					`${formatCount(named.length - MOST_LISTED + 1)} more`,
				],
	);
}

function sourceTexts(
	fields: readonly FieldDescription[],
	source: SheetSource | undefined,
): Texts {
	if (source === undefined) {
		return {};
	}
	return Object.fromEntries(
		fields.flatMap((field) => {
			const value = source.row.body[field.name];
			return value === null || value === undefined || typeof value === "object"
				? []
				: [[field.name, String(value)]];
		}),
	);
}

export function AddComponentSheet({
	open,
	onOpenChange,
	...props
}: AddComponentProps & {
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const { source } = props;
	const title =
		source === undefined
			? `Add ${singular(props.componentType)}`
			: `${source.mode === "edit" ? "Edit" : "Duplicate"} ${source.row.body.name}`;
	return (
		<Sheet open={open} onOpenChange={onOpenChange}>
			<SheetContent className="gap-0 data-[side=right]:sm:max-w-md">
				<SheetHeader className="border-b">
					<SheetTitle>{title}</SheetTitle>
					<SheetDescription>
						{source?.mode === "edit" ? "Changes go to" : "Added to"} your draft.
						Fields left empty take the framework default.
					</SheetDescription>
				</SheetHeader>
				{open && (
					<AddComponentForm {...props} onDone={() => onOpenChange(false)} />
				)}
			</SheetContent>
		</Sheet>
	);
}

function AddComponentForm({
	scope,
	baseVersion,
	type,
	componentType,
	fields,
	shownColumns,
	rows,
	targetsOf,
	incoming,
	helpers,
	source,
	onDone,
}: AddComponentProps & { onDone: () => void }) {
	const editing = source?.mode === "edit" ? source.row : undefined;
	const { clearRefusal } = useComponentsEditor();
	const inUse = namesInUse(
		editing === undefined
			? rows
			: rows.filter((row) => row.key !== editing.key),
	);
	const newBase = `New ${singular(componentType)}`;
	const [names, setNames] = useState<readonly NameEntry[]>(() => [
		{
			id: 0,
			text:
				editing !== undefined
					? editing.body.name
					: nextFreeName(source?.row.body.name ?? newBase, inUse),
		},
	]);
	const nextNameId = useRef(1);
	const [touchedNames, setTouchedNames] = useState<ReadonlySet<number>>(
		new Set(),
	);
	const [focusName, setFocusName] = useState<number>();
	const series = new Set(source?.series);
	const heldSeries = fields.filter(
		(field) => editing !== undefined && series.has(field.name),
	);
	const heldCurves = fields.filter(
		(field) =>
			editing !== undefined &&
			!series.has(field.name) &&
			isCurve(editing.body[field.name]),
	);
	const inputs = fields
		.filter(offered)
		.filter(
			(field) => !heldSeries.includes(field) && !heldCurves.includes(field),
		);
	const isUsual = (field: FieldDescription) =>
		field.default_rank !== null || shownColumns.has(field.name);
	const [initial] = useState<Texts>(() => sourceTexts(inputs, source));
	const [texts, setTexts] = useState<Texts>(initial);
	const [showAll, setShowAll] = useState(() =>
		fields.some(
			(field) =>
				field.required !== true && !isUsual(field) && field.name in texts,
		),
	);
	const [attempted, setAttempted] = useState(false);
	const [warnings, setWarnings] = useState<Messages>({});
	const [listedErrors, setListedErrors] = useState<Messages>({});

	const required = inputs.filter((field) => field.required === true);
	const usual = inputs.filter(
		(field) => field.required !== true && isUsual(field),
	);
	const others = inputs.filter(
		(field) => field.required !== true && !isUsual(field),
	);

	const trimmedNames = names.map((entry) => entry.text.trim());
	const trimmed = trimmedNames[0] ?? "";
	const nameErrors = trimmedNames.map(
		(name, index) =>
			nameProblem(name, "", inUse) ??
			(trimmedNames.indexOf(name) < index
				? `${name} is listed twice.`
				: undefined),
	);
	const shownNameErrors = names.map((entry, index) =>
		attempted || touchedNames.has(entry.id) ? nameErrors[index] : undefined,
	);

	const newNames = (lines: readonly string[]) =>
		lines.map((text) => ({ id: nextNameId.current++, text }));
	const touch = (entries: readonly NameEntry[]) =>
		setTouchedNames(
			(current) => new Set([...current, ...entries.map((entry) => entry.id)]),
		);
	const changeName = (index: number, text: string) => {
		const entry = names[index];
		if (entry === undefined) {
			return;
		}
		setNames(spliced(names, index, 1, [{ ...entry, text }]));
		touch([entry]);
	};
	const addName = (after: number) => {
		const taken = new Set([...inUse, ...trimmedNames]);
		const added = newNames([
			nameAfter(trimmedNames[after] ?? "", taken, newBase),
		]);
		setNames(spliced(names, after + 1, 0, added));
		setFocusName(added[0]?.id);
	};
	const removeName = (index: number) => {
		const kept = spliced(names, index, 1);
		setNames(kept);
		setFocusName(kept[Math.max(0, index - 1)]?.id);
	};
	const pasteNames = (index: number, lines: readonly string[]) => {
		const added = newNames(lines.slice(0, MOST_NAMES - names.length + 1));
		setNames(spliced(names, index, 1, added));
		touch(added);
	};

	const parsed = new Map(
		inputs.map((field) => [
			field.name,
			parseValue(field, texts[field.name] ?? ""),
		]),
	);
	const errorOf = (field: FieldDescription): string | undefined => {
		const result = parsed.get(field.name);
		return (
			listedErrors[field.name] ??
			(result !== undefined && "error" in result ? result.error : undefined)
		);
	};

	// A field is written only when its text changed, so a value the form cannot show
	// exactly (an explicit empty string) is left as the draft holds it.
	const applyEdit = (
		row: DraftRow,
		values: readonly (readonly [string, unknown])[],
	) => {
		const key = { type, name: row.key };
		const changed = values.filter(
			([field, value]) =>
				(texts[field] ?? "") !== (initial[field] ?? "") &&
				!sameValue(value, row.body[field] ?? null),
		);
		const renamed = trimmed !== row.body.name;
		for (const [field] of changed) {
			clearRefusal(type, row.key, field);
		}
		if (renamed) {
			clearRefusal(type, row.key, "name");
		}
		if (changed.length > 0 || renamed) {
			updateDraft(scope.project, scope.network, baseVersion, (draft) => {
				const edited = changed.reduce(
					(next, [field, value]) =>
						editField(next, key, field, value, row.saved),
					draft,
				);
				return renamed
					? renameComponent(edited, key, trimmed, row.saved, incoming)
					: edited;
			});
		}
		onDone();
	};

	const submit = (event: FormEvent) => {
		event.preventDefault();
		setAttempted(true);
		if (
			nameErrors.some((error) => error !== undefined) ||
			inputs.some((field) => errorOf(field) !== undefined)
		) {
			return;
		}
		const values = inputs.flatMap((field) => {
			const result = parsed.get(field.name);
			return result !== undefined && "value" in result
				? [[field.name, result.value] as const]
				: [];
		});
		if (editing !== undefined) {
			applyEdit(editing, values);
			return;
		}
		const records = expandColumnar({
			...Object.fromEntries(values),
			name: trimmedNames,
		});
		if ("problem" in records) {
			return;
		}
		const bodies = records.map((record) => ({
			...Object.fromEntries(
				Object.entries(record).filter(([, value]) => value !== null),
			),
			name: String(record.name),
		}));
		const before = readDraft(scope.project, scope.network);
		updateDraft(scope.project, scope.network, baseVersion, (draft) =>
			bodies.reduce((next, body) => createComponent(next, type, body), draft),
		);
		if (bodies.length > 1) {
			toastUndo(bodies.length, before);
		}
		onDone();
	};

	const toastUndo = (count: number, before: Draft | undefined) => {
		const after = draftRevision(scope.project, scope.network);
		toast.success(
			`Added ${formatCount(count)} ${typeLabel(type)} to your draft.`,
			{
				action: {
					label: "Undo",
					onClick: () => {
						if (draftRevision(scope.project, scope.network) !== after) {
							toast.error(
								"Your draft changed after the add, so it was not undone.",
							);
							return;
						}
						writeDraft(scope.project, scope.network, before);
					},
				},
			},
		);
	};

	const advisories = constraintAdvisories(componentType, fields, texts);

	const helperContext = {
		...scope,
		type,
		fields: inputs,
		values: Object.fromEntries(
			[...parsed].flatMap(([field, result]) =>
				"value" in result && result.value !== null
					? [[field, result.value]]
					: [],
			),
		),
	};

	const setText = (field: string, text: string) =>
		setTexts((current) => ({ ...current, [field]: text }));

	const renderField = (field: FieldDescription) => (
		<SheetField
			key={field.name}
			scope={scope}
			field={field}
			targets={targetsOf(field)}
			text={texts[field.name] ?? ""}
			error={attempted ? errorOf(field) : undefined}
			warning={warnings[field.name] ?? advisories[field.name]}
			helpers={helpersFor(helpers, field, type)}
			helperContext={helperContext}
			onText={(text) => setText(field.name, text)}
			onWarning={(warning) =>
				setWarnings((current) => withMessage(current, field.name, warning))
			}
			onListedError={(error) =>
				setListedErrors((current) => withMessage(current, field.name, error))
			}
		/>
	);

	return (
		<form noValidate onSubmit={submit} className="flex min-h-0 flex-1 flex-col">
			<div className="@container flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				{source?.mode === "duplicate" && (
					<HeldNote
						label="Series are not copied"
						fields={fields.filter((field) => series.has(field.name))}
					/>
				)}
				<HeldNote label="Series are not edited here" fields={heldSeries} />
				<HeldNote label="Curves are not edited here" fields={heldCurves} />
				<FieldGroup className="gap-2">
					<NamesField
						names={names}
						errors={shownNameErrors}
						several={editing === undefined}
						focus={focusName}
						onFocused={() => setFocusName(undefined)}
						onChange={changeName}
						onAdd={addName}
						onRemove={removeName}
						onPaste={pasteNames}
					/>
					{required.map(renderField)}
				</FieldGroup>
				{usual.length > 0 && (
					<SheetSection title="Common fields">
						{usual.map(renderField)}
					</SheetSection>
				)}
				{others.length > 0 &&
					(showAll ? (
						<SheetSection title="Other fields">
							{others.map(renderField)}
						</SheetSection>
					) : (
						<Button
							type="button"
							variant="link"
							className="h-auto self-start p-0"
							onClick={() => setShowAll(true)}
						>
							Show all {inputs.length} fields
						</Button>
					))}
			</div>
			<SheetFooter className="flex-row flex-wrap justify-end border-t">
				{names.length > 1 && (
					<p className="basis-full text-muted-foreground text-sm">
						Adds {listNames(trimmedNames)}.
					</p>
				)}
				<Button type="button" variant="outline" onClick={onDone}>
					Cancel
				</Button>
				<Button type="submit">
					{editing !== undefined
						? "Apply to draft"
						: names.length > 1
							? `Add ${formatCount(names.length)} ${typeLabel(type)} to draft`
							: "Add to draft"}
				</Button>
			</SheetFooter>
		</form>
	);
}
