import { useLingui } from "@lingui/react/macro";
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
import { utf16Range } from "@tz-ps-conductor/sdk/expressions/position";
import {
	type ExpressionMode,
	syntaxRefusal,
} from "@tz-ps-conductor/sdk/expressions/syntax";
import type { ConstraintQuantity } from "@tz-ps-conductor/sdk/generated/model/constraintQuantity";
import type { FieldDescription } from "@tz-ps-conductor/sdk/generated/model/fieldDescription";
import type { MeasureDescription } from "@tz-ps-conductor/sdk/generated/model/measureDescription";
import {
	getGetFrameworkConstraintVocabularyQueryOptions,
	getGetFrameworkMeasuresQueryOptions,
	getListFrameworkComponentTypesQueryOptions,
} from "@tz-ps-conductor/sdk/generated/registry/registry";
import {
	type KeyboardEvent,
	type Ref,
	useEffect,
	useId,
	useImperativeHandle,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	fieldOfFilterKey,
	isNumeric,
	measuresOf,
	targetOf,
	typeFieldsQueryOptions,
} from "@/features/expressions/expression-fields";
import {
	ExpressionText,
	type Underline,
} from "@/features/expressions/expression-text";
import { cn } from "@/lib/utils";

// Ported from frontend/src/features/networks/constraint-editor.tsx: a textarea whose text
// is transparent over a coloured copy of it, with completion, bracket matching and
// auto-pairing. A workflow has no network at edit time, so a value does not complete.

const DIMENSIONS = ["components", "time"];
const PAIRS: Record<string, string> = { "(": ")", "[": "]", '"': '"' };
const STEPPED_OVER = new Set([")", "]", '"']);
const WORD = /[\p{L}\p{N}_]/u;
// A registry read moves only when the server's framework does.
const STATIC = Number.POSITIVE_INFINITY;

interface Offer {
	text: string;
	hint?: string;
	/** What accepting it writes, where that is not `text`. */
	insert?: string;
	/** A function: accepting it writes its brackets, or steps into ones already there. */
	call?: true;
}

// The overlay repeats the textarea's box, so its text lands on the characters it colours.
const BOXES = {
	inline:
		"col-start-1 row-start-1 h-5.5 min-w-10 max-w-3xl overflow-hidden rounded-md px-1.5 py-0.5 font-mono text-xs leading-4.5 whitespace-pre",
	block:
		"col-start-1 row-start-1 min-h-24 w-full rounded-lg border px-2.5 py-2 font-mono text-sm leading-relaxed whitespace-pre-wrap break-words",
};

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

export interface ExpressionEditorHandle {
	focus: () => void;
}

/** An expression, coloured as it is typed, with completion from the framework's registry. */
export function ExpressionEditor({
	framework,
	mode,
	value,
	onChange,
	onBlur,
	onFocus,
	onExpand,
	underlines = [],
	label,
	variant = "inline",
	isRefused,
	ref,
	className,
}: {
	// The framework the completions come from, which a network variable names. None: the
	// editor colours and checks the syntax alone.
	framework: string | undefined;
	mode: ExpressionMode;
	value: string;
	onChange: (value: string) => void;
	onBlur?: () => void;
	onFocus?: () => void;
	/** Opens a larger editor, which Alt+Enter asks for. */
	onExpand?: () => void;
	/** In UTF-16 units, such as a server refusal's position. */
	underlines?: readonly Underline[];
	label: string;
	variant?: "inline" | "block";
	isRefused?: boolean;
	ref?: Ref<ExpressionEditorHandle>;
	className?: string;
}) {
	const { t } = useLingui();
	const example = framework && EXAMPLES[framework.toLowerCase()]?.[mode];
	const listId = useId();
	const box = useRef<HTMLTextAreaElement>(null);
	const overlay = useRef<HTMLSpanElement>(null);
	const pendingCursor = useRef<number | undefined>(undefined);
	const [cursor, setCursor] = useState(value.length);
	const [open, setOpen] = useState(false);
	const [focused, setFocused] = useState(false);
	const [selected, setSelected] = useState(0);
	useImperativeHandle(ref, () => ({ focus: () => box.current?.focus() }), []);
	const completion = useMemo(
		() => (open ? completionAt(value, cursor) : undefined),
		[open, value, cursor],
	);
	const completedType =
		completion === undefined || !("type" in completion)
			? undefined
			: completion.type;
	const known = framework ?? "";
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(known),
		enabled: framework !== undefined && completion !== undefined,
		staleTime: STATIC,
	});
	const vocabulary = useQuery({
		...getGetFrameworkConstraintVocabularyQueryOptions(known),
		enabled:
			framework !== undefined &&
			mode === "constraint" &&
			completion !== undefined,
		staleTime: STATIC,
	}).data?.quantities;
	const fields = useQuery({
		...typeFieldsQueryOptions(known, types.data, completedType),
		staleTime: STATIC,
	}).data?.fields;
	const measures = useQuery({
		...getGetFrameworkMeasuresQueryOptions(known),
		enabled:
			framework !== undefined && mode === "derived" && completion !== undefined,
		staleTime: STATIC,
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
	const targetFields = useQuery({
		...typeFieldsQueryOptions(known, types.data, target),
		staleTime: STATIC,
	}).data?.fields;
	const functionWord = t`function`;
	const offers = useMemo(
		() =>
			offersOf(completion, {
				mode,
				types:
					types.data?.items.map(({ component_type }) => component_type) ?? [],
				vocabulary: vocabulary ?? [],
				measures: measuresOf(measures),
				fields: fields ?? [],
				target,
				targetFields: targetFields ?? [],
				functionWord,
			}),
		[
			completion,
			mode,
			types.data,
			vocabulary,
			measures,
			fields,
			target,
			targetFields,
			functionWord,
		],
	);
	const paired = useMemo(
		() => (focused ? bracketPairAt(value, cursor) : []),
		[focused, value, cursor],
	);
	const syntax = useMemo(
		() => (value.trim() === "" ? undefined : syntaxRefusal(value, mode)),
		[value, mode],
	);
	const marks = useMemo<Underline[]>(
		() => [
			...underlines,
			...(syntax === undefined
				? []
				: [utf16Range(value, syntax.position, syntax.end)]),
		],
		[underlines, syntax, value],
	);
	const showing = completion !== undefined && offers.length > 0;
	const active = Math.min(selected, offers.length - 1);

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
		if (event.key === "Enter" && event.altKey && onExpand !== undefined) {
			event.preventDefault();
			onExpand();
			return;
		}
		if (autoPair(event)) {
			return;
		}
		if (!showing) {
			// One line on the node: Enter and Escape hand the focus back.
			if (
				variant === "inline" &&
				(event.key === "Enter" || event.key === "Escape")
			) {
				event.preventDefault();
				event.currentTarget.blur();
			}
			return;
		}
		if (event.key === "ArrowDown" || event.key === "ArrowUp") {
			event.preventDefault();
			const delta = event.key === "ArrowDown" ? 1 : -1;
			setSelected((active + delta + offers.length) % offers.length);
		} else if (event.key === "Enter" || event.key === "Tab") {
			event.preventDefault();
			pick(offers[active]);
		} else if (event.key === "Escape") {
			// A dialog closes on an Escape that reaches it; this one closes only the list.
			event.stopPropagation();
			event.preventDefault();
			setOpen(false);
		}
	};

	const boxClass = BOXES[variant];
	return (
		<span
			className={cn(
				"relative inline-grid align-middle",
				variant === "block" && "grid w-full",
				className,
			)}
		>
			<textarea
				ref={box}
				rows={1}
				spellCheck={false}
				autoComplete="off"
				wrap={variant === "inline" ? "off" : "soft"}
				role="combobox"
				aria-label={label}
				title={syntax?.message ?? t`Completions: Ctrl+Space or Alt+Space`}
				aria-autocomplete="list"
				aria-expanded={showing}
				aria-controls={showing ? listId : undefined}
				aria-activedescendant={showing ? `${listId}-${active}` : undefined}
				aria-invalid={isRefused || syntax !== undefined || undefined}
				className={cn(
					boxClass,
					"resize-none bg-accent text-transparent caret-foreground outline-none placeholder:text-foreground-faint hover:bg-secondary focus:bg-card focus:ring-2 focus:ring-ring/60",
					variant === "inline" && "field-sizing-content",
					variant === "block" && "border-input bg-card hover:bg-card",
					isRefused && "ring-1 ring-destructive/60",
				)}
				placeholder={example ? t`e.g. ${example}` : t`expression`}
				value={value}
				onChange={(event) => {
					setCursor(event.target.selectionStart);
					setSelected(0);
					setOpen(true);
					onChange(event.target.value);
				}}
				onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
				onScroll={(event) => {
					// The coloured copy scrolls with the text it lies under.
					if (overlay.current === null) return;
					overlay.current.scrollLeft = event.currentTarget.scrollLeft;
					overlay.current.scrollTop = event.currentTarget.scrollTop;
				}}
				onKeyDown={onKeyDown}
				onFocus={() => {
					setFocused(true);
					onFocus?.();
				}}
				onBlur={() => {
					setOpen(false);
					setFocused(false);
					onBlur?.();
				}}
			/>
			<span
				ref={overlay}
				aria-hidden
				className={cn(
					boxClass,
					"pointer-events-none border-transparent text-foreground",
				)}
			>
				<ExpressionText text={value} underlines={marks} marked={paired} />
				{value.endsWith("\n") && " "}
			</span>
			{showing && (
				<div
					id={listId}
					role="listbox"
					aria-label={t`Completions`}
					className="absolute start-0 top-full z-30 mt-1 max-h-60 w-max min-w-56 max-w-96 overflow-y-auto rounded-lg bg-popover p-1 text-sm text-popover-foreground shadow-menu"
				>
					{offers.map((offer, index) => (
						<div
							key={offer.text}
							id={`${listId}-${index}`}
							role="option"
							tabIndex={-1}
							aria-selected={index === active}
							className={cn(
								"flex cursor-default items-center gap-3 rounded-sm px-2 py-1 font-mono text-xs",
								index === active && "bg-brand-soft",
							)}
							onMouseDown={(event) => {
								event.preventDefault();
								pick(offer);
							}}
						>
							{offer.text}
							{offer.hint !== undefined && offer.hint !== "" && (
								<span className="ms-auto font-sans text-xs text-foreground-faint">
									{offer.hint}
								</span>
							)}
						</div>
					))}
				</div>
			)}
		</span>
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
	/** The completed type's fields. */
	fields: readonly FieldDescription[];
	/** The type a step names, and its fields. */
	target: string | undefined;
	targetFields: readonly FieldDescription[];
	functionWord: string;
}

function offersOf(
	completion: Completion | undefined,
	sources: OfferSources,
): Offer[] {
	if (completion === undefined) {
		return [];
	}
	const { mode, vocabulary, fields, functionWord } = sources;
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
					hint: functionWord,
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
				hint: functionWord,
				call: true as const,
			})),
			...offersFor(completion, [...units.keys()]).map((text) => ({
				text,
				hint: units.get(text) ?? undefined,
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
	// A workflow has no network at edit time, so no component's value completes.
	return [];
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
