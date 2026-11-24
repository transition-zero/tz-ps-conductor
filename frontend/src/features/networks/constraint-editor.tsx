import { useQuery } from "@tanstack/react-query";
import { bracketPairAt } from "@tz-ps-conductor/sdk/expressions/brackets";
import {
	accept,
	CONSTRAINT_FUNCTIONS,
	type Completion,
	completionAt,
	LANGUAGE_FUNCTIONS,
	offersFor,
} from "@tz-ps-conductor/sdk/expressions/completion";
import type { Range } from "@tz-ps-conductor/sdk/expressions/position";
import type { ExpressionMode } from "@tz-ps-conductor/sdk/expressions/syntax";
import type { ComponentBody } from "@tz-ps-conductor/sdk/generated/model/componentBody";
import type { ConstraintQuantity } from "@tz-ps-conductor/sdk/generated/model/constraintQuantity";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import type { MeasureDescription } from "@tz-ps-conductor/sdk/generated/model/measureDescription";
import type { Network } from "@tz-ps-conductor/sdk/generated/model/network";
import {
	getGetFrameworkMeasuresQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import { cn } from "cn";
import {
	type KeyboardEvent,
	useEffect,
	useId,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { componentRowsQueryOptions } from "#/features/components/rows/component-rows";
import {
	ExpressionText,
	type Underline,
} from "#/lib/expressions/expression-text";
import { Textarea } from "#/ui/components/textarea";
import {
	fieldOfFilterKey,
	isNumeric,
	targetOf,
	typeFieldsQueryOptions,
} from "./expression-fields";
import { measuresOf } from "./measures";

const DIMENSIONS = ["components", "time"];

const PAIRS: Record<string, string> = { "(": ")", "[": "]", '"': '"' };
const STEPPED_OVER = new Set([")", "]", '"']);
const WORD = /[\p{L}\p{N}_]/u;

interface Offer {
	text: string;
	hint?: string;
	/** What accepting it writes, where that is not `text`. */
	insert?: string;
	/** A function: accepting it writes its brackets, or steps into ones already there. */
	call?: true;
}

// The overlay repeats the textarea's box, so its text lands on the characters it colours.
const BOX =
	"col-start-1 row-start-1 rounded-lg border px-2.5 py-2 font-mono text-base md:text-sm whitespace-pre-wrap break-words";

const EXAMPLES: Record<string, Record<ExpressionMode, string>> = {
	pypsa: {
		constraint: "sum(Generator.p_nom) <= 200",
		derived: "mean(Bus.marginal_price, over=time)",
	},
	calliope: {
		constraint: "sum(Tech.flow_out) <= 60000",
		derived: "sum(TechNode.flow_cap_max)",
	},
};

export function ConstraintEditor({
	id,
	framework,
	network,
	mode = "constraint",
	vocabulary,
	value,
	onChange,
	onBlur,
	onCursorChange,
	underlines,
	unknown,
	className,
	"aria-invalid": invalid,
	"aria-describedby": describedBy,
}: {
	id: string;
	framework: string;
	// The network whose components complete a value. A workflow has none at edit time, so
	// the type and the field complete and the value does not.
	network?: Network;
	mode?: ExpressionMode;
	vocabulary: readonly ConstraintQuantity[];
	value: string;
	onChange: (value: string) => void;
	onBlur: () => void;
	/** In UTF-16 units, as the textarea counts. */
	onCursorChange?: (cursor: number) => void;
	underlines?: readonly Underline[];
	/** Names drawn in the error colour, in UTF-16 units. */
	unknown?: readonly Range[];
	className?: string;
	"aria-invalid"?: boolean;
	"aria-describedby"?: string;
}) {
	const example = EXAMPLES[framework.toLowerCase()]?.[mode];
	const listId = useId();
	const box = useRef<HTMLTextAreaElement>(null);
	const pendingCursor = useRef<number | undefined>(undefined);
	const [cursor, setCursor] = useState(value.length);
	const [open, setOpen] = useState(false);
	const [focused, setFocused] = useState(false);
	const [selected, setSelected] = useState(0);
	const completion = useMemo(
		() => (open ? completionAt(value, cursor) : undefined),
		[open, value, cursor],
	);
	const values = useValues(framework, network, completion);
	const completedType =
		completion === undefined || !("type" in completion)
			? undefined
			: completion.type;
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled:
			completedType !== undefined ||
			(mode === "derived" && completion?.kind === "type"),
	});
	const fields = useQuery(
		typeFieldsQueryOptions(framework, types.data, completedType),
	).data?.fields;
	const measures = useQuery({
		...getGetFrameworkMeasuresQueryOptions(framework),
		enabled: mode === "derived",
	}).data;
	const step =
		completion?.kind === "attribute" || completion?.kind === "key"
			? completion.step
			: undefined;
	const stepField =
		completion?.kind === "key"
			? fieldOfFilterKey(fields ?? [], step ?? "")
			: fields?.find(({ name }) => name === step);
	const target = step === undefined ? undefined : targetOf(stepField);
	const targetFields = useQuery(
		typeFieldsQueryOptions(framework, types.data, target),
	).data?.fields;
	const offers = useMemo(
		() =>
			offersOf(completion, {
				mode,
				types:
					types.data?.items.map(({ component_type }) => component_type) ?? [],
				vocabulary,
				measures: measuresOf(measures),
				values,
				fields: fields ?? [],
				target,
				targetFields: targetFields ?? [],
			}),
		[
			completion,
			mode,
			types.data,
			vocabulary,
			measures,
			values,
			fields,
			target,
			targetFields,
		],
	);
	const paired = useMemo(
		() => (focused ? bracketPairAt(value, cursor) : []),
		[focused, value, cursor],
	);
	const showing = completion !== undefined && offers.length > 0;
	const active = Math.min(selected, offers.length - 1);

	useEffect(() => {
		onCursorChange?.(cursor);
	}, [cursor, onCursorChange]);

	// The list is absolutely placed, so any scrolling container clips it below its edge.
	useEffect(() => {
		if (showing) {
			document
				.getElementById(`${listId}-${active}`)
				?.scrollIntoView({ block: "nearest" });
		}
	}, [showing, active, listId]);

	useLayoutEffect(() => {
		if (pendingCursor.current !== undefined && box.current !== null) {
			box.current.setSelectionRange(
				pendingCursor.current,
				pendingCursor.current,
			);
			pendingCursor.current = undefined;
		}
	});

	const pick = (offer: Offer | undefined) => {
		if (completion === undefined || offer === undefined) {
			return;
		}
		const next = accept(value, cursor, completion, offer.insert ?? offer.text);
		if (offer.call) {
			if (next.text[next.cursor] === "(") {
				next.cursor += 1;
			} else {
				next.text = `${next.text.slice(0, next.cursor)}()${next.text.slice(next.cursor)}`;
				next.cursor += 1;
			}
		}
		pendingCursor.current = next.cursor;
		const [from, to, inserted] = changeBetween(value, next.text);
		if (!insertNatively(box.current, from, to, inserted)) {
			onChange(next.text);
		}
		setCursor(next.cursor);
		setOpen(false);
	};

	const autoPair = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		const area = event.currentTarget;
		const at = area.selectionStart;
		if (
			at !== area.selectionEnd ||
			event.ctrlKey ||
			event.metaKey ||
			event.altKey ||
			event.nativeEvent.isComposing
		) {
			return false;
		}
		if (STEPPED_OVER.has(event.key) && value[at] === event.key) {
			event.preventDefault();
			area.setSelectionRange(at + 1, at + 1);
			setCursor(at + 1);
			return true;
		}
		const closer = PAIRS[event.key];
		const before = value[at - 1] ?? "";
		const after = value[at] ?? "";
		if (
			closer === undefined ||
			WORD.test(after) ||
			(event.key === '"' && (WORD.test(before) || before === '"'))
		) {
			return false;
		}
		event.preventDefault();
		if (!insertNatively(area, at, at, event.key + closer)) {
			onChange(value.slice(0, at) + event.key + closer + value.slice(at));
		}
		pendingCursor.current = at + 1;
		setCursor(at + 1);
		setSelected(0);
		setOpen(true);
		return true;
	};

	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if ((event.ctrlKey || event.altKey) && event.code === "Space") {
			event.preventDefault();
			setCursor(event.currentTarget.selectionStart);
			setSelected(0);
			setOpen(true);
			return;
		}
		if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
			return;
		}
		if (autoPair(event) || !showing) {
			return;
		}
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			const step = event.key === "ArrowDown" ? 1 : -1;
			setSelected((active + step + offers.length) % offers.length);
		} else if (event.key === "Enter" || event.key === "Tab") {
			event.preventDefault();
			pick(offers[active]);
		} else if (event.key === "Escape") {
			// The dialog closes on an Escape that reaches it; this one closes only the list.
			event.stopPropagation();
			setOpen(false);
		}
	};

	return (
		<div className="relative grid">
			<Textarea
				ref={box}
				id={id}
				rows={4}
				spellCheck={false}
				autoComplete="off"
				role="combobox"
				title="Completions: Ctrl+Space or Alt+Space"
				aria-autocomplete="list"
				aria-expanded={showing}
				aria-controls={showing ? listId : undefined}
				aria-activedescendant={showing ? `${listId}-${active}` : undefined}
				aria-invalid={invalid}
				aria-describedby={describedBy}
				className={cn(BOX, "text-transparent caret-foreground", className)}
				placeholder={example && `e.g. ${example}`}
				value={value}
				onChange={(event) => {
					setCursor(event.target.selectionStart);
					setSelected(0);
					setOpen(true);
					onChange(event.target.value);
				}}
				onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
				onKeyDown={onKeyDown}
				onFocus={() => setFocused(true)}
				onBlur={() => {
					setOpen(false);
					setFocused(false);
					onBlur();
				}}
			/>
			<div
				aria-hidden
				className={cn(
					BOX,
					"pointer-events-none border-transparent text-foreground",
				)}
			>
				<ExpressionText
					text={value}
					underlines={underlines}
					marked={paired}
					unknown={unknown}
				/>
				{value.endsWith("\n") && " "}
			</div>
			{showing && (
				<div
					id={listId}
					role="listbox"
					aria-label="Completions"
					className="absolute inset-x-0 top-full z-10 mt-1 max-h-60 overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground text-sm shadow-md ring-1 ring-foreground/10"
				>
					{offers.map((offer, index) => (
						<div
							key={offer.text}
							id={`${listId}-${index}`}
							role="option"
							tabIndex={-1}
							aria-selected={index === active}
							data-selected={index === active || undefined}
							className="flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 font-mono data-selected:bg-muted"
							onMouseDown={(event) => {
								event.preventDefault();
								pick(offer);
							}}
						>
							{offer.text}
							{offer.hint !== undefined && (
								<span className="ms-auto font-sans text-muted-foreground text-xs">
									{offer.hint}
								</span>
							)}
						</div>
					))}
				</div>
			)}
		</div>
	);
}

// Where the browser has `execCommand`, the edit goes through it, so that Undo takes back
// this change alone; a value set through React drops the step from the undo stack.
function insertNatively(
	box: HTMLTextAreaElement | null,
	from: number,
	to: number,
	inserted: string,
): boolean {
	if (box === null || typeof document.execCommand !== "function") {
		return false;
	}
	box.setSelectionRange(from, to);
	return document.execCommand("insertText", false, inserted);
}

// The range of `before` that `after` replaces, and what it is replaced with.
function changeBetween(
	before: string,
	after: string,
): [number, number, string] {
	let head = 0;
	while (
		head < before.length &&
		head < after.length &&
		before[head] === after[head]
	) {
		head += 1;
	}
	let tail = 0;
	while (
		tail < before.length - head &&
		tail < after.length - head &&
		before[before.length - 1 - tail] === after[after.length - 1 - tail]
	) {
		tail += 1;
	}
	return [head, before.length - tail, after.slice(head, after.length - tail)];
}

interface OfferSources {
	mode: ExpressionMode;
	/** Every component type, which a derived value may name. */
	types: readonly string[];
	vocabulary: readonly ConstraintQuantity[];
	measures: readonly MeasureDescription[];
	values: readonly string[];
	/** The completed type's fields. */
	fields: readonly FieldDescription[];
	/** The type a step names, and its fields. */
	target: string | undefined;
	targetFields: readonly FieldDescription[];
}

function offersOf(
	completion: Completion | undefined,
	sources: OfferSources,
): Offer[] {
	if (completion === undefined) {
		return [];
	}
	const { mode, vocabulary, values, fields } = sources;
	const quantities = vocabulary.map((quantity) => {
		const [type = "", attribute = ""] = quantity.name.split(".");
		return { ...quantity, type, attribute };
	});
	if (completion.kind === "type") {
		if (mode === "constraint") {
			const types = [...new Set(quantities.map(({ type }) => type))];
			return [
				...offersFor(completion, types).map((text) => ({ text })),
				...offersFor(completion, CONSTRAINT_FUNCTIONS).map((text) => ({
					text,
					hint: "function",
					call: true as const,
				})),
			];
		}
		const units = new Map(
			sources.measures.map(({ name, unit }) => [name, unit]),
		);
		const functions = LANGUAGE_FUNCTIONS.filter((name) => !units.has(name));
		return [
			...offersFor(completion, sources.types).map((text) => ({ text })),
			...offersFor(completion, functions).map((text) => ({
				text,
				hint: "function",
				call: true as const,
			})),
			...offersFor(completion, [...units.keys()]).map((text) => ({
				text,
				hint: units.get(text),
				call: true as const,
			})),
			...keywordOffers(completion),
		];
	}
	if (completion.kind === "keyword") {
		return mode === "derived" ? keywordOffers(completion) : [];
	}
	if (completion.kind === "over") {
		return offersFor(completion, DIMENSIONS).map((text) => ({ text }));
	}
	if (completion.kind === "attribute") {
		if (completion.step !== undefined) {
			return sources.target === undefined
				? []
				: attributeOffers(completion, sources.target, {
						...sources,
						fields: sources.targetFields,
					});
		}
		const steps = fields
			.map((field) => ({ field, target: targetOf(field) }))
			.filter(({ target }) => target !== undefined);
		return [
			...attributeOffers(completion, completion.type, sources),
			...offersFor(
				completion,
				steps.map(({ field }) => field.name),
			).map((text) => ({
				text,
				hint: `→ ${steps.find(({ field }) => field.name === text)?.target}`,
			})),
		];
	}
	if (completion.kind === "key") {
		if (completion.step !== undefined) {
			const inputs = sources.targetFields
				.filter(({ kind }) => kind === "input")
				.map(({ name }) => name);
			return offersFor(completion, inputs).map((text) => ({ text }));
		}
		const held = quantities.filter(({ type }) => type === completion.type);
		const keys =
			mode === "derived"
				? [
						"name",
						...fields
							.filter(({ kind }) => kind === "input")
							.map(({ name }) => name),
					]
				: [...new Set(held.flatMap(({ filter_keys }) => filter_keys))];
		return offersFor(completion, keys).map((text) => {
			const target = targetOf(fieldOfFilterKey(fields, text));
			return target === undefined ? { text } : { text, hint: `→ ${target}` };
		});
	}
	return offersFor(completion, values).map((text) => ({ text }));
}

// A condition is a derived value's alone, so only a derived value offers its keywords.
function keywordOffers(
	completion: Extract<Completion, { kind: "type" | "keyword" }>,
): Offer[] {
	return offersFor(completion, completion.keywords).map((text) => ({
		text,
		insert: `${text} `,
	}));
}

// A constraint offers the vocabulary's quantities; a derived value any number the type
// holds, results included.
function attributeOffers(
	completion: Completion,
	type: string,
	{ mode, vocabulary, fields }: OfferSources,
): Offer[] {
	const kinds = new Map(
		mode === "derived"
			? fields.filter(isNumeric).map(({ name, kind }) => [name, kind])
			: vocabulary
					.filter(({ name }) => name.startsWith(`${type}.`))
					.map(({ name, kind }) => [name.slice(type.length + 1), kind]),
	);
	return offersFor(completion, [...kinds.keys()]).map((text) => ({
		text,
		hint: [kinds.get(text), fields.find(({ name }) => name === text)?.unit]
			.filter(Boolean)
			.join(" · "),
	}));
}

// The values the type's components hold for the filter key being completed, read from
// the type's rows at the network's version.
function useValues(
	framework: string,
	network: Network | undefined,
	completion: Completion | undefined,
): string[] {
	const wanted =
		completion?.kind === "value" && network !== undefined
			? completion
			: undefined;
	const typeName = wanted?.type;
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: wanted !== undefined,
	});
	const token = types.data?.items.find(
		({ component_type }) => component_type === typeName,
	)?.url_token;
	const rows = useQuery({
		...componentRowsQueryOptions(
			network?.project ?? "",
			network?.name ?? "",
			token ?? "",
			network?.version_id ?? undefined,
		),
		enabled: token !== undefined,
	});
	return useMemo(() => {
		if (wanted === undefined || rows.data === undefined) {
			return [];
		}
		const held = rows.data.items.flatMap((row) => heldValues(row, wanted.key));
		return [...new Set(held)].sort((a, b) => a.localeCompare(b));
	}, [wanted, rows.data]);
}

// A type with no `bus` is filtered by its `bus0`, as the API reads the key; `bus0`
// and `bus1` each read their own end.
function heldValues(row: ComponentBody, key: string): string[] {
	if (key === "name") {
		return [row.name];
	}
	const held = key === "bus" ? (row.bus ?? row.bus0) : row[key];
	return typeof held === "string" && held !== "" ? [held] : [];
}
