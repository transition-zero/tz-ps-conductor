import type { ExtendedFloat } from "@tz-ps-conductor/sdk/generated/model/extendedFloat";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import { ParameterGroup } from "@tz-ps-conductor/sdk/generated/model/parameterGroup";
import type { PortFamily } from "@tz-ps-conductor/sdk/generated/model/portFamily";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { CopySeriesDialog } from "#/features/series/copy-series-dialog";
import { parseCsv } from "#/features/series/csv";
import { LoadSeriesDialog } from "#/features/series/load-series-dialog";
import {
	axisFingerprint,
	fallbackOf,
	withValues,
} from "#/features/series/series-draft";
import { formatCount } from "#/lib/format-number";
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
	type DraftRow,
	editField,
	type IncomingField,
	renameComponent,
	sameValue,
} from "../draft/draft";
import { editSeriesDraft, updateDraft } from "../draft/store";
import { useComponentsEditor } from "../editor-context";
import { type FieldHelper, helpersFor } from "../field-helper";
import {
	nameProblem,
	namesInUse,
	nextFreeName,
	type Parsed,
	parseValue,
} from "../grid/values";
import {
	bothName,
	fieldMatcher,
	isNameKey,
	matchedField,
	refusedHeader,
} from "../import/map-columns";
import { readComponents } from "../import/read-components";
import type { NetworkScope, ReferenceTarget } from "../reference-command";
import { singular, typeLabel } from "../type-label";
import {
	MOST_NAMES,
	NAME_INPUT_ID,
	type NameEntry,
	NamesField,
} from "./names-field";
import { constraintAdvisories, type Messages } from "./sense-warning";
import {
	HeldNote,
	type NameCell,
	SheetField,
	SheetSection,
	type SheetSeries,
} from "./sheet-field";
import { type HeldSeries, useSourceSeries } from "./source-series";

export interface AddComponentProps {
	scope: NetworkScope;
	network: Network;
	baseVersion: string;
	type: string;
	componentType: string;
	fields: readonly FieldDescription[];
	portFamilies: readonly PortFamily[];
	shownColumns: ReadonlySet<string>;
	rows: readonly DraftRow[];
	targetsOf: (field: FieldDescription) => ReferenceTarget[];
	incoming: readonly IncomingField[];
	helpers: readonly FieldHelper[];
	source?: SheetSource;
}

// `row` is as the draft shows it; `series` names the fields it holds a series for,
// which a component body cannot carry, and `draftOnly` those the network has not saved,
// undefined until the series index is read.
export interface SheetSource {
	mode: "duplicate" | "edit";
	row: DraftRow;
	series: readonly string[];
	draftOnly: readonly string[] | undefined;
}

type Texts = Readonly<Record<string, string>>;

const NO_SERIES: HeldSeries = {};
const NO_ATTRIBUTES: readonly string[] = [];
const NO_TIMESTEPS: readonly string[] = [];

// A separate field's texts, by field and then by `NameEntry.id`.
type PerName = Readonly<Record<string, Readonly<Record<number, string>>>>;

function withMessage(
	messages: Messages,
	key: string,
	message: string | undefined,
): Messages {
	const { [key]: _, ...rest } = messages;
	return message === undefined ? rest : { ...rest, [key]: message };
}

const cellKey = (field: string, id: number) => `${field}:${id}`;

function spreadMessage(
	messages: Messages,
	field: string,
	ids: readonly number[],
): Messages {
	const { [field]: message, ...rest } = messages;
	return message === undefined
		? rest
		: {
				...rest,
				...Object.fromEntries(ids.map((id) => [cellKey(field, id), message])),
			};
}

function gatherMessage(
	messages: Messages,
	field: string,
	id: number,
): Messages {
	const rest = Object.fromEntries(
		Object.entries(messages).filter(([key]) => !key.startsWith(`${field}:`)),
	);
	return withMessage(rest, field, messages[cellKey(field, id)]);
}

// A series-only field takes no single value, so a form cannot set it.
const offered = (field: FieldDescription) =>
	field.series_support !== "required";

const COMMITTABLE = "committable";

const inUnitCommitment = (field: FieldDescription) =>
	field.name !== COMMITTABLE && field.group === ParameterGroup.unit_commitment;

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

// `members` are port-family members a paste named that `fields` lacks, each placed after
// its family's base and the members already there, as the grid places them.
function withMembers(
	fields: readonly FieldDescription[],
	members: readonly FieldDescription[],
	portFamilies: readonly PortFamily[],
): readonly FieldDescription[] {
	if (members.length === 0) {
		return fields;
	}
	const placed = [...fields];
	for (const member of members) {
		if (placed.some((field) => field.name === member.name)) {
			continue;
		}
		const family = portFamilies
			.map((family) => ({ family, pattern: new RegExp(family.pattern) }))
			.find(({ pattern }) => pattern.test(member.name));
		let after = placed.length;
		if (family !== undefined) {
			const last = [...placed]
				.reverse()
				.findIndex(
					(field) =>
						field.name === family.family.base ||
						family.pattern.test(field.name),
				);
			if (last >= 0) {
				after = placed.length - last;
			}
		}
		placed.splice(after, 0, member);
	}
	return placed;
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
	const [unsaved, setUnsaved] = useState(false);
	const [asking, setAsking] = useState(false);
	const title =
		source === undefined
			? `Add ${singular(props.componentType)}`
			: `${source.mode === "edit" ? "Edit" : "Duplicate"} ${source.row.body.name}`;
	return (
		<Sheet
			open={open}
			onOpenChange={(next) => {
				if (!next && unsaved) {
					setAsking(true);
				} else {
					onOpenChange(next);
				}
			}}
		>
			<AlertDialog open={asking} onOpenChange={setAsking}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>Discard your input?</AlertDialogTitle>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogCancel>Keep editing</AlertDialogCancel>
						<AlertDialogAction
							variant="destructive"
							onClick={() => {
								setAsking(false);
								onOpenChange(false);
							}}
						>
							Discard
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
			<SheetContent
				className="gap-0 data-[side=right]:sm:max-w-md"
				initialFocus={() => {
					const name = document.getElementById(NAME_INPUT_ID);
					if (name instanceof HTMLInputElement) {
						name.select();
					}
					return name;
				}}
			>
				<SheetHeader className="border-b">
					<SheetTitle>{title}</SheetTitle>
					<SheetDescription>
						{source?.mode === "edit" ? "Changes go to" : "Added to"} your draft.
						Fields left empty take the framework default.
					</SheetDescription>
				</SheetHeader>
				{open && (
					<AddComponentForm
						{...props}
						onDone={() => onOpenChange(false)}
						onUnsaved={setUnsaved}
					/>
				)}
			</SheetContent>
		</Sheet>
	);
}

function AddComponentForm({
	scope,
	network,
	baseVersion,
	type,
	componentType,
	fields: given,
	portFamilies,
	shownColumns,
	rows,
	targetsOf,
	incoming,
	helpers,
	source,
	onDone,
	onUnsaved,
}: AddComponentProps & {
	onDone: () => void;
	onUnsaved: (unsaved: boolean) => void;
}) {
	const editing = source?.mode === "edit" ? source.row : undefined;
	const { clearRefusal, undoable } = useComponentsEditor();
	const inUse = namesInUse(
		editing === undefined
			? rows
			: rows.filter((row) => row.key !== editing.key),
	);
	const newBase = `New ${singular(componentType)}`;
	const [initialName] = useState(() =>
		editing !== undefined
			? editing.body.name
			: nextFreeName(source?.row.body.name ?? newBase, inUse),
	);
	const [names, setNames] = useState<readonly NameEntry[]>(() => [
		{ id: 0, text: initialName },
	]);
	const nextNameId = useRef(1);
	const [touchedNames, setTouchedNames] = useState<ReadonlySet<number>>(
		new Set(),
	);
	const [focusName, setFocusName] = useState<number>();
	const [pastedMembers, setPastedMembers] = useState<
		readonly FieldDescription[]
	>([]);
	const fields = withMembers(given, pastedMembers, portFamilies);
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
	const hasCommittable = inputs.some((field) => field.name === COMMITTABLE);
	const isCommitment = (field: FieldDescription) =>
		hasCommittable && inUnitCommitment(field);
	const isUsual = (field: FieldDescription) =>
		field.default_rank !== null ||
		shownColumns.has(field.name) ||
		field.name === COMMITTABLE;
	const [initial, setInitial] = useState<Texts>(() =>
		sourceTexts(inputs, source),
	);
	const [texts, setTexts] = useState<Texts>(initial);
	const [separate, setSeparate] = useState<PerName>({});
	const [showAll, setShowAll] = useState(() =>
		fields.some(
			(field) =>
				field.required !== true &&
				!isUsual(field) &&
				!isCommitment(field) &&
				field.name in texts,
		),
	);
	const [attempted, setAttempted] = useState(false);
	const [seriesValues, setSeriesValues] = useState<HeldSeries>(NO_SERIES);
	const [fallbacks] = useState(() =>
		Object.fromEntries(
			fields.map((field) => [
				field.name,
				fallbackOf(field, source?.row.body[field.name]),
			]),
		),
	);
	const sourceSeries = useSourceSeries(
		{ project: scope.project, network: scope.network, type },
		source?.row.key ?? "",
		source?.mode === "duplicate" ? source.series : NO_ATTRIBUTES,
		source?.mode === "duplicate" ? source.draftOnly : NO_ATTRIBUTES,
		fallbacks,
		network.timesteps ?? NO_TIMESTEPS,
	);
	const [copiedSeries, setCopiedSeries] = useState<HeldSeries>(NO_SERIES);
	const [notCopied, setNotCopied] = useState<readonly string[]>([]);
	// Copied once there is something to copy, so an index read after the sheet opened
	// still copies. A series loaded by hand meanwhile is kept, and a field whose value
	// was typed meanwhile takes no series. What failed then stays named, though a later
	// read of it succeeds.
	useEffect(() => {
		if (
			sourceSeries.state === "read" &&
			copiedSeries === NO_SERIES &&
			Object.keys(sourceSeries.series).length > 0
		) {
			const untouched = Object.fromEntries(
				Object.entries(sourceSeries.series).filter(
					([attribute]) =>
						(texts[attribute] ?? "") === (initial[attribute] ?? "") &&
						Object.values(separate[attribute] ?? {}).every(
							(text) => text === (initial[attribute] ?? ""),
						),
				),
			);
			setSeriesValues((current) => ({ ...untouched, ...current }));
			setCopiedSeries(untouched);
			setNotCopied(sourceSeries.failed);
		}
	}, [sourceSeries, copiedSeries, texts, initial, separate]);
	const [seriesDialog, setSeriesDialog] = useState<{
		field: FieldDescription;
		via: "load" | "copy";
	}>();
	const [pasteProblem, setPasteProblem] = useState<string>();
	const [warnings, setWarnings] = useState<Messages>({});
	const [listedErrors, setListedErrors] = useState<Messages>({});

	const unsaved =
		names.length !== 1 ||
		names[0]?.text !== initialName ||
		Object.values(separate).some((byId) =>
			Object.values(byId).some((text) => text !== ""),
		) ||
		Object.keys({ ...initial, ...texts }).some(
			(field) => (texts[field] ?? "") !== (initial[field] ?? ""),
		) ||
		Object.keys({ ...seriesValues, ...copiedSeries }).some(
			(attribute) => seriesValues[attribute] !== copiedSeries[attribute],
		);
	useEffect(() => {
		onUnsaved(unsaved);
		return () => onUnsaved(false);
	}, [unsaved, onUnsaved]);

	const seriesOnly =
		editing === undefined
			? fields.filter((field) => field.series_support === "required")
			: [];
	const listed = [...inputs, ...seriesOnly];
	const required = listed.filter((field) => field.required === true);
	const commitment = listed.filter(
		(field) => field.required !== true && isCommitment(field),
	);
	const usual = listed.filter(
		(field) =>
			field.required !== true && isUsual(field) && !commitment.includes(field),
	);
	const others = listed.filter(
		(field) =>
			field.required !== true && !isUsual(field) && !commitment.includes(field),
	);
	const committing =
		texts[COMMITTABLE] === "true" ||
		Object.values(separate[COMMITTABLE] ?? {}).includes("true") ||
		commitment.some(
			(field) =>
				(texts[field.name] ?? "") !== "" ||
				Object.values(separate[field.name] ?? {}).some((text) => text !== ""),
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
	const reshapeSeparate = (
		change: (
			byId: Readonly<Record<number, string>>,
		) => Readonly<Record<number, string>>,
	) =>
		setSeparate((current) =>
			Object.fromEntries(
				Object.entries(current).map(([field, byId]) => [field, change(byId)]),
			),
		);
	const toSeparate = (field: string) => {
		const ids = names.map((entry) => entry.id);
		setSeparate((current) => ({
			...current,
			[field]: Object.fromEntries(ids.map((id) => [id, texts[field] ?? ""])),
		}));
		setWarnings((current) => spreadMessage(current, field, ids));
		setListedErrors((current) => spreadMessage(current, field, ids));
	};
	const toSingle = (fields: readonly string[], id: number) => {
		setTexts((current) => ({
			...current,
			...Object.fromEntries(
				fields.map((field) => [field, separate[field]?.[id] ?? ""]),
			),
		}));
		setSeparate((current) =>
			Object.fromEntries(
				Object.entries(current).filter(([field]) => !fields.includes(field)),
			),
		);
		const gather = (messages: Messages) =>
			fields.reduce((next, field) => gatherMessage(next, field, id), messages);
		setWarnings(gather);
		setListedErrors(gather);
	};

	const addName = (after: number) => {
		const taken = new Set([...inUse, ...trimmedNames]);
		const added = newNames([
			nameAfter(trimmedNames[after] ?? "", taken, newBase),
		]);
		const above = names[after];
		setNames(spliced(names, after + 1, 0, added));
		reshapeSeparate((byId) => ({
			...byId,
			...Object.fromEntries(
				added.map((entry) => [
					entry.id,
					above === undefined ? "" : (byId[above.id] ?? ""),
				]),
			),
		}));
		setFocusName(added[0]?.id);
	};
	const removeName = (index: number) => {
		const removed = names[index];
		const kept = spliced(names, index, 1);
		const [only] = kept;
		setNames(kept);
		if (kept.length === 1 && only !== undefined) {
			toSingle(Object.keys(separate), only.id);
		} else if (removed !== undefined) {
			reshapeSeparate(
				({ [removed.id]: _, ...byId }: Readonly<Record<number, string>>) =>
					byId,
			);
		}
		setFocusName(kept[Math.max(0, index - 1)]?.id);
	};
	const pasteTable = (text: string): boolean => {
		const read = readComponents(text);
		if ("problem" in read) {
			const table = parseCsv(text);
			const headed =
				"rows" in table &&
				(table.rows[0]?.cells ?? []).some((cell) => isNameKey(cell.trim()));
			if (headed) {
				setPasteProblem(read.problem);
			}
			return headed;
		}
		const nameHeader = read.headers.find(isNameKey);
		if (nameHeader === undefined) {
			return false;
		}
		const fieldOf = fieldMatcher(fields, portFamilies);
		const matched = new Map<string, FieldDescription>();
		const portMembers: FieldDescription[] = [];
		for (const header of read.headers) {
			const named = matchedField(fieldOf(header));
			const member =
				named !== undefined &&
				offered(named) &&
				!fields.some((field) => field.name === named.name)
					? named
					: undefined;
			const field =
				inputs.find((input) => input.name === named?.name) ?? member;
			if (
				header !== nameHeader &&
				field !== undefined &&
				![...matched.values()].some(({ name }) => name === field.name)
			) {
				matched.set(header, field);
				if (field === member) {
					portMembers.push(member);
				}
			}
		}
		const unnamed = read.rows.find(
			(row) => (row.cells.get(nameHeader) ?? "").trim() === "",
		);
		const filled = (header: string) =>
			read.rows.some((row) => (row.cells.get(header) ?? "").trim() !== "");
		const unmatched = read.headers.find(
			(header) =>
				header !== nameHeader && !matched.has(header) && filled(header),
		);
		if (unnamed !== undefined) {
			setPasteProblem(`Row ${unnamed.label} has no name.`);
			return true;
		}
		if (unmatched !== undefined) {
			const target = fieldOf(unmatched);
			const field = matchedField(target);
			const earlier = [...matched].find(
				([, taken]) => taken.name === field?.name,
			)?.[0];
			setPasteProblem(
				earlier !== undefined && field !== undefined
					? bothName(earlier, unmatched, field.name)
					: refusedHeader(unmatched, target),
			);
			return true;
		}
		const rows = read.rows.slice(0, MOST_NAMES);
		const added = newNames(
			rows.map((row) => (row.cells.get(nameHeader) ?? "").trim()),
		);
		const shared: Record<string, string> = {};
		const split: Record<string, Record<number, string>> = {};
		for (const [header, field] of matched) {
			const values = rows.map((row) => (row.cells.get(header) ?? "").trim());
			if (values.every((value) => value === "")) {
				continue;
			}
			if (values.every((value) => value === values[0])) {
				shared[field.name] = values[0] ?? "";
			} else {
				split[field.name] = Object.fromEntries(
					added.map((entry, at) => [entry.id, values[at] ?? ""]),
				);
			}
		}
		const members = portMembers.filter(
			({ name }) => name in shared || name in split,
		);
		if (
			members.length > 0 ||
			others.some((field) => field.name in { ...shared, ...split })
		) {
			setShowAll(true);
		}
		setPastedMembers((current) => [...current, ...members]);
		setPasteProblem(undefined);
		setNames(added);
		setTexts((current) => ({ ...current, ...shared }));
		setSeparate(split);
		setWarnings({});
		setListedErrors({});
		touch(added);
		return true;
	};
	const pasteNames = (
		index: number,
		lines: readonly string[],
		text: string,
	) => {
		if (pasteTable(text)) {
			return;
		}
		const replaced = names[index];
		const added = newNames(lines.slice(0, MOST_NAMES - names.length + 1));
		setNames(spliced(names, index, 1, added));
		if (replaced !== undefined) {
			reshapeSeparate(
				({
					[replaced.id]: text = "",
					...byId
				}: Readonly<Record<number, string>>) => ({
					...byId,
					...Object.fromEntries(added.map((entry) => [entry.id, text])),
				}),
			);
		}
		touch(added);
	};
	const pasteColumn = (
		field: string,
		index: number,
		lines: readonly string[],
	) =>
		setSeparate((current) => ({
			...current,
			[field]: {
				...current[field],
				...Object.fromEntries(
					names
						.slice(index, index + lines.length)
						.map((entry, offset) => [entry.id, lines[offset] ?? ""]),
				),
			},
		}));

	const isSeparate = (field: FieldDescription) =>
		separate[field.name] !== undefined;
	const parse = (field: FieldDescription, id?: number): Parsed =>
		parseValue(
			field,
			id === undefined
				? (texts[field.name] ?? "")
				: (separate[field.name]?.[id] ?? ""),
		);
	const errorOf = (
		field: FieldDescription,
		id?: number,
	): string | undefined => {
		const result = parse(field, id);
		return (
			listedErrors[id === undefined ? field.name : cellKey(field.name, id)] ??
			("error" in result ? result.error : undefined)
		);
	};
	const errorsOf = (field: FieldDescription) =>
		isSeparate(field)
			? names.map((entry) => errorOf(field, entry.id))
			: [errorOf(field)];
	const parsedValue = (result: Parsed) =>
		"value" in result ? result.value : null;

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
			inputs.some((field) =>
				errorsOf(field).some((error) => error !== undefined),
			)
		) {
			return;
		}
		const parsed = inputs.map((field) => ({
			name: field.name,
			separate: isSeparate(field),
			values: isSeparate(field)
				? names.map((entry) => parsedValue(parse(field, entry.id)))
				: [parsedValue(parse(field))],
		}));
		if (editing !== undefined) {
			applyEdit(
				editing,
				parsed.map(({ name, separate, values }) => [
					name,
					separate ? values : values[0],
				]),
			);
			return;
		}
		const bodies = trimmedNames.map((name, index) => ({
			...Object.fromEntries(
				parsed
					.map(
						({ name: field, separate, values }) =>
							[field, separate ? values[index] : values[0]] as const,
					)
					.filter(([, value]) => value !== null),
			),
			name,
		}));
		const add = () => {
			updateDraft(scope.project, scope.network, baseVersion, (draft) =>
				bodies.reduce((next, body) => createComponent(next, type, body), draft),
			);
			const series = Object.entries(seriesValues);
			if (series.length > 0) {
				editSeriesDraft(scope.project, scope.network, (draft) =>
					series.reduce(
						(next, [attribute, { values, axis }]) =>
							trimmedNames.reduce(
								(withName, component) =>
									withValues(
										withName,
										{ version: baseVersion, axis },
										{ type, attribute, component },
										values,
									),
								next,
							),
						draft,
					),
				);
			}
		};
		if (bodies.length > 1) {
			undoable(add);
			toast.success(
				`Added ${formatCount(bodies.length)} ${typeLabel(type)} to your draft.`,
			);
		} else {
			add();
		}
		onDone();
	};

	const advisories: Messages = Object.assign(
		{},
		...names.map((entry) =>
			constraintAdvisories(componentType, fields, {
				...texts,
				...Object.fromEntries(
					Object.entries(separate).map(([field, byId]) => [
						field,
						byId[entry.id] ?? "",
					]),
				),
			}),
		),
	);

	const helperContext = {
		...scope,
		type,
		fields: inputs,
		values: Object.fromEntries(
			inputs.flatMap((field) => {
				const value = isSeparate(field) ? null : parsedValue(parse(field));
				return value === null ? [] : [[field.name, value]];
			}),
		),
	};

	const setText = (field: string, text: string) =>
		setTexts((current) => ({ ...current, [field]: text }));
	// The filled name counts as the form's starting value, so closing asks nothing.
	const fillOnly = (field: string, name: string) => {
		setInitial((current) => ({ ...current, [field]: name }));
		setTexts((current) =>
			(current[field] ?? "") === "" ? { ...current, [field]: name } : current,
		);
	};
	const setCell = (field: string, id: number, text: string) =>
		setSeparate((current) => ({
			...current,
			[field]: { ...current[field], [id]: text },
		}));

	const cells = (field: FieldDescription): NameCell[] =>
		names.map((entry, index) => {
			const key = cellKey(field.name, entry.id);
			return {
				id: entry.id,
				name: trimmedNames[index] || `Name ${index + 1}`,
				text: separate[field.name]?.[entry.id] ?? "",
				error: attempted ? errorOf(field, entry.id) : undefined,
				warning: warnings[key],
				onText: (text) => setCell(field.name, entry.id, text),
				onWarning: (warning) =>
					setWarnings((current) => withMessage(current, key, warning)),
				onListedError: (error) =>
					setListedErrors((current) => withMessage(current, key, error)),
				onPaste: (lines) => pasteColumn(field.name, index, lines),
			};
		});

	const first = names[0];
	const seriesOf = (field: FieldDescription): SheetSeries | undefined =>
		editing === undefined && field.series_support !== "none"
			? {
					count: seriesValues[field.name]?.values.length,
					onLoad: () => setSeriesDialog({ field, via: "load" }),
					onCopy: () => setSeriesDialog({ field, via: "copy" }),
					onRemove: () =>
						setSeriesValues(({ [field.name]: _, ...rest }) => rest),
				}
			: undefined;
	const holdSeries = (field: FieldDescription) => (values: ExtendedFloat[]) => {
		const axis = axisFingerprint(network.timesteps ?? []);
		setSeriesValues((current) => ({
			...current,
			[field.name]: { values, axis },
		}));
		if (isSeparate(field)) {
			toSingle([field.name], first?.id ?? 0);
		}
		setText(field.name, "");
	};
	const seriesAddress = seriesDialog && {
		project: scope.project,
		network: scope.network,
		type,
		attribute: seriesDialog.field.name,
		component: trimmedNames[0] || newBase,
	};

	const renderField = (field: FieldDescription) => (
		<SheetField
			key={field.name}
			series={seriesOf(field)}
			scope={scope}
			field={field}
			targets={targetsOf(field)}
			shared={{
				text: texts[field.name] ?? "",
				error: attempted ? errorOf(field) : undefined,
				warning: warnings[field.name] ?? advisories[field.name],
				onText: (text) => setText(field.name, text),
				onWarning: (warning) =>
					setWarnings((current) => withMessage(current, field.name, warning)),
				onListedError: (error) =>
					setListedErrors((current) => withMessage(current, field.name, error)),
				onOnlyName:
					editing === undefined && field.required === true
						? (name) => fillOnly(field.name, name)
						: undefined,
			}}
			perName={isSeparate(field) ? cells(field) : undefined}
			helpers={helpersFor(helpers, field, type)}
			helperContext={helperContext}
			onSeparate={
				names.length > 1 && first !== undefined
					? (on) =>
							on ? toSeparate(field.name) : toSingle([field.name], first.id)
					: undefined
			}
		/>
	);

	return (
		<>
			<form
				noValidate
				onSubmit={submit}
				className="flex min-h-0 flex-1 flex-col"
			>
				<div className="@container flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
					{sourceSeries.state === "read" && (
						<HeldNote
							label="Series could not be copied"
							fields={fields.filter((field) =>
								(copiedSeries === NO_SERIES
									? sourceSeries.failed
									: notCopied
								).includes(field.name),
							)}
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
						{pasteProblem !== undefined && (
							<p role="alert" className="text-destructive text-sm">
								{pasteProblem}
							</p>
						)}
						{required.map(renderField)}
					</FieldGroup>
					{usual.length > 0 && (
						<SheetSection title="Common fields">
							{usual.map(renderField)}
						</SheetSection>
					)}
					{committing && commitment.length > 0 && (
						<SheetSection title="Unit commitment">
							{commitment.map(renderField)}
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
								Show all {listed.length} fields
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
					<Button type="submit" disabled={sourceSeries.state === "reading"}>
						{editing !== undefined
							? "Apply to draft"
							: names.length > 1
								? `Add ${formatCount(names.length)} ${typeLabel(type)} to draft`
								: "Add to draft"}
					</Button>
				</SheetFooter>
			</form>
			{/* Outside the form: a dialog's submit bubbles up the React tree through its portal. */}
			{seriesDialog !== undefined && seriesAddress !== undefined && (
				<>
					<LoadSeriesDialog
						network={network}
						address={seriesAddress}
						held={undefined}
						fallback={fallbackOf(
							seriesDialog.field,
							parsedValue(parse(seriesDialog.field)),
						)}
						intoForm={holdSeries(seriesDialog.field)}
						open={seriesDialog.via === "load"}
						onOpenChange={(open) => !open && setSeriesDialog(undefined)}
					/>
					<CopySeriesDialog
						network={network}
						address={seriesAddress}
						unit={seriesDialog.field.unit}
						held={undefined}
						intoForm={holdSeries(seriesDialog.field)}
						open={seriesDialog.via === "copy"}
						onOpenChange={(open) => !open && setSeriesDialog(undefined)}
					/>
				</>
			)}
		</>
	);
}
