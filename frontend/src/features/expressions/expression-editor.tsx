import { useLingui } from "@lingui/react/macro";
import { useQuery } from "@tanstack/react-query";
import { bracketPairAt } from "@tz-ps-conductor/sdk/expressions/brackets";
import {
	accept,
	type Completion,
	completionAt,
} from "@tz-ps-conductor/sdk/expressions/completion";
import { ExpressionParser } from "@tz-ps-conductor/sdk/expressions/generated/ExpressionParser";
import { utf16Offset } from "@tz-ps-conductor/sdk/expressions/position";
import {
	type ExpressionMode,
	tokenStream,
} from "@tz-ps-conductor/sdk/expressions/syntax";
import type {
	ConstraintCheckProblem,
	Network,
} from "@tz-ps-conductor/sdk/generated/model";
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
	componentTypeQueryOptions,
	referenceRowsQueryOptions,
} from "@/features/components/utils";
import { ON_MAC } from "@/features/drafts/constants";
import { ExpressionProblems } from "@/features/expressions/expression-problems";
import {
	type ExpressionPreviewSource,
	ExpressionReference,
} from "@/features/expressions/expression-reference";
import {
	ExpressionText,
	type Underline,
} from "@/features/expressions/expression-text";
import { type Offer, offersOf } from "@/features/expressions/offers";
import {
	fieldOfFilterKey,
	heldValues,
	measuresOf,
	spanOf,
	targetOf,
} from "@/features/expressions/utils";
import { FieldHelp } from "@/features/forms/field-help";
import { FloatingField } from "@/features/forms/floating-field";
import { useDebounced } from "@/hooks/use-debounced";
import { cn } from "@/lib/utils";
import { ScrollArea } from "@/ui/scroll-area";

/** The network an expression is written for: its framework names what completes, and its rows the values. */
export type ExpressionNetwork = Pick<
	Network,
	"project" | "name" | "framework" | "version_id"
>;

export interface ExpressionCheck {
	/**
	 * Undefined until the check describes the text the box holds. Positions count that
	 * text with LF line endings, as the box does.
	 */
	problems: readonly ConstraintCheckProblem[] | undefined;
	/** Set when the check could not be made, with the server's reason if it gave one: the text is unchecked. */
	failure?: { detail: string | undefined };
}

const LIST_DELAY_MS = 400;

const PAIRS: Record<string, string> = { "(": ")", "[": "]", '"': '"' };
const STEPPED_OVER = new Set([")", "]", '"']);
const WORD = /[\p{L}\p{N}_]/u;
const WORDS = /^[\p{L}\p{N}_]*/u;
const SPACED_WORDS = /^[\p{L}\p{N}_ ]*/u;

// The overlay repeats the textarea's box, so its text lands on the characters it colours.
const BOX =
	"col-start-1 row-start-1 min-h-11.5 w-full rounded-lg border px-3 py-3 font-mono text-sm leading-5 whitespace-pre-wrap break-words";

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

/**
 * An expression box: coloured by token, with completions from the framework's registry
 * as it is typed and on Ctrl+Space or Alt+Space.
 */
export type ExpressionEditorProps = {
	mode: ExpressionMode;
	label: string;
	required?: boolean;
	value: string;
	onBlur?: () => void;
	/** The check of `value`; none for an expression that is only read. */
	check?: ExpressionCheck;
	/** What "Matches" previews a reference with; none hides it. */
	preview?: ExpressionPreviewSource;
	/** Marks beside the ones `check` gives, for a refusal the form around the box holds. */
	underlines?: readonly Underline[];
	/** Set where the form around the box refuses its text, beside what the check finds. */
	invalid?: boolean;
	/** The id of the form's own reason for refusing it, read with the box. */
	describedBy?: string;
	/** Called on Alt+Enter, for a one-line box that opens larger somewhere else. */
	onExpand?: () => void;
	/**
	 * "field" draws the label, the help and the problems around the box. "inline" and
	 * "block" draw the box alone, for a place that labels it itself; "inline" is one line
	 * that grows with its text.
	 */
	variant?: "field" | "inline" | "block";
	ref?: Ref<HTMLTextAreaElement>;
} & (
	| {
			network: ExpressionNetwork;
			framework?: never;
	  }
	| {
			/**
			 * The framework alone, where there is no network yet: the box then offers the
			 * framework's names but no component's rows.
			 */
			framework: string | undefined;
			network?: never;
	  }
) &
	(
		| { readOnly?: false; onChange: (value: string) => void }
		| {
				/** Read, with "At the cursor", but neither typed into nor completed. */
				readOnly: true;
				onChange?: (value: string) => void;
		  }
	);

export function ExpressionEditor({
	network,
	framework: givenFramework,
	mode,
	label,
	underlines: marks = [],
	onExpand,
	variant = "field",
	required = false,
	value: given,
	onChange,
	onBlur,
	check,
	preview,
	readOnly = false,
	invalid: refused = false,
	describedBy,
	ref,
}: ExpressionEditorProps) {
	const { t } = useLingui();
	// A textarea holds and counts its text with LF line endings alone.
	const value = given.replaceAll("\r\n", "\n");
	const id = useId();
	const listId = useId();
	const box = useRef<HTMLTextAreaElement>(null);
	useImperativeHandle(ref, () => box.current as HTMLTextAreaElement, []);
	const pendingCursor = useRef<number | undefined>(undefined);
	const [cursor, setCursor] = useState(value.length);
	const [open, setOpen] = useState(false);
	const [focused, setFocused] = useState(false);
	// The offer chosen by its text, so it stays chosen as offers arrive around it.
	const [chosen, setChosen] = useState<string | undefined>(undefined);
	const framework = network?.framework ?? givenFramework ?? "";
	const example = EXAMPLES[framework.toLowerCase()]?.[mode];

	const completion = useMemo(
		() => (open ? completionAt(value, cursor) : undefined),
		[open, value, cursor],
	);
	const sources = useOfferSources(network, framework, mode, completion);
	const words = useMemo(
		() => ({
			function: t({ message: "function", context: "a completion's kind" }),
			kinds: {
				input: t({ message: "input", context: "an attribute's kind" }),
				variable: t({ message: "variable", context: "an attribute's kind" }),
				result: t({ message: "result", context: "an attribute's kind" }),
			},
		}),
		[t],
	);
	const offers = useMemo(
		() => offersOf(decoded(completion), { ...sources, mode, words }),
		[completion, sources, mode, words],
	);
	const paired = useMemo(
		() => (focused ? bracketPairAt(value, cursor) : []),
		[focused, value, cursor],
	);
	const problems = check?.problems;
	const underlines = useMemo(
		() => [...underlinesOf(value, problems ?? []), ...marks],
		[value, problems, marks],
	);
	const invalid =
		refused ||
		(problems?.some(({ severity }) => severity === "error") ?? false);
	// The marks follow every keystroke; the status speaks only once the text holds still.
	// Every edit restarts the quiet, even one that brings back the text before it.
	const [edit, setEdit] = useState({ value, revision: 0 });
	if (edit.value !== value) {
		setEdit({ value, revision: edit.revision + 1 });
	}
	const still = useDebounced(edit.revision, LIST_DELAY_MS) === edit.revision;
	const failure = check?.failure;
	const [listed, setListed] = useState({ text: value, problems, failure });
	useEffect(() => {
		if (still) setListed({ text: value, problems, failure });
	}, [still, value, problems, failure]);
	const showing = completion !== undefined && offers.length > 0;
	const active = Math.max(
		0,
		offers.findIndex(({ text }) => text === chosen),
	);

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

	const write = (from: number, to: number, inserted: string, next: string) => {
		if (!insertNatively(box.current, from, to, inserted)) {
			onChange?.(next);
		}
	};

	const pick = (offer: Offer | undefined) => {
		if (completion === undefined || offer === undefined) {
			return;
		}
		const next = accepted(value, cursor, completion, offer);
		if (offer.call) {
			if (next.text[next.cursor] !== "(") {
				next.text = `${next.text.slice(0, next.cursor)}()${next.text.slice(next.cursor)}`;
			}
			next.cursor += 1;
		}
		pendingCursor.current = next.cursor;
		const [from, to, inserted] = changeBetween(value, next.text);
		write(from, to, inserted, next.text);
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
		const quoted = quotedAt(value, at);
		if (quoted !== undefined) {
			// Inside a quoted value a bracket is text; only the closing quote steps over.
			if (value[at] !== event.key || !quoted.closingAt) return false;
			event.preventDefault();
			area.setSelectionRange(at + 1, at + 1);
			setCursor(at + 1);
			return true;
		}
		if (STEPPED_OVER.has(event.key) && value[at] === event.key) {
			event.preventDefault();
			area.setSelectionRange(at + 1, at + 1);
			setCursor(at + 1);
			return true;
		}
		if (
			event.key === " " &&
			afterIn(value, at) &&
			!WORD.test(value[at] ?? "") &&
			!/^\s*\(/u.test(value.slice(at))
		) {
			event.preventDefault();
			write(at, at, " ()", `${value.slice(0, at)} ()${value.slice(at)}`);
			pendingCursor.current = at + 2;
			setCursor(at + 2);
			setChosen(undefined);
			setOpen(true);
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
		write(
			at,
			at,
			event.key + closer,
			value.slice(0, at) + event.key + closer + value.slice(at),
		);
		pendingCursor.current = at + 1;
		setCursor(at + 1);
		setChosen(undefined);
		setOpen(true);
		return true;
	};

	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (readOnly || event.nativeEvent.isComposing || event.keyCode === 229) {
			return;
		}
		if ((event.ctrlKey || event.altKey) && event.code === "Space") {
			event.preventDefault();
			setCursor(event.currentTarget.selectionStart);
			setChosen(undefined);
			setOpen(true);
			return;
		}
		if (event.key === "Enter" && event.altKey && onExpand !== undefined) {
			event.preventDefault();
			onExpand();
			return;
		}
		if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
			return;
		}
		if (autoPair(event) || !showing) {
			return;
		}
		const plain =
			!event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey;
		if ((event.key === "ArrowDown" || event.key === "ArrowUp") && plain) {
			event.preventDefault();
			const step = event.key === "ArrowDown" ? 1 : -1;
			setChosen(offers[(active + step + offers.length) % offers.length]?.text);
		} else if (
			(event.key === "Enter" && plain) ||
			(event.key === "Tab" && !event.shiftKey)
		) {
			event.preventDefault();
			pick(offers[active]);
		} else if (event.key === "Escape") {
			// A panel or dialog closes on an Escape that reaches it; this one closes only the list.
			event.stopPropagation();
			event.preventDefault();
			setOpen(false);
		}
	};

	const help =
		mode === "constraint"
			? t`A quantity, a comparison, then a number or another quantity.`
			: t`A quantity, or a reading of one over time or over components.`;
	const shown = example === undefined ? undefined : `\`${example}\``;
	const keys = ON_MAC
		? t`⌃Space or ⌥Space lists the names you can use.`
		: t`Ctrl+Space or Alt+Space lists the names you can use.`;
	const expressionBox = (
		<div className="relative grid">
			<textarea
				ref={box}
				id={id}
				rows={1}
				spellCheck={false}
				autoComplete="off"
				aria-required={required}
				// Only the field variant draws a label element beside the box.
				aria-label={variant === "field" ? undefined : label}
				aria-describedby={[
					describedBy,
					`${id}-check ${id}-cursor ${id}-matches`,
				]
					.filter(Boolean)
					.join(" ")}
				{...(!readOnly && {
					"aria-autocomplete": "list",
					"aria-controls": showing ? listId : undefined,
					"aria-activedescendant": showing ? `${listId}-${active}` : undefined,
				})}
				aria-invalid={invalid || undefined}
				readOnly={readOnly}
				wrap={variant === "inline" ? "off" : "soft"}
				className={cn(
					BOX,
					"field-sizing-content resize-none aria-invalid:border-destructive text-transparent caret-foreground outline-none transition-colors placeholder:text-foreground-faint hover:border-foreground-faint focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25",
					variant === "inline"
						? "min-h-0 w-auto border-transparent bg-transparent px-1 py-0"
						: "border-input bg-card",
				)}
				placeholder={example === undefined ? undefined : t`e.g. ${example}`}
				value={value}
				onChange={(event) => {
					setCursor(event.target.selectionStart);
					setChosen(undefined);
					setOpen(true);
					onChange?.(event.target.value);
				}}
				onSelect={(event) => setCursor(event.currentTarget.selectionStart)}
				onKeyDown={onKeyDown}
				onFocus={() => setFocused(true)}
				onBlur={() => {
					setOpen(false);
					setFocused(false);
					onBlur?.();
				}}
			/>
			<div
				aria-hidden
				className={cn(
					BOX,
					"pointer-events-none border-transparent text-foreground",
					variant === "inline" && "min-h-0 w-auto px-1 py-0",
				)}
			>
				<ExpressionText text={value} marked={paired} underlines={underlines} />
				{value.endsWith("\n") && " "}
			</div>
			{showing && (
				<div
					id={listId}
					role="listbox"
					aria-label={t`Completions`}
					className="absolute inset-x-0 top-full z-30 mt-1 rounded-lg bg-popover text-popover-foreground shadow-menu"
					// The list never takes the focus: a press on it would blur the box and close it.
					onMouseDown={(event) => event.preventDefault()}
				>
					<ScrollArea viewportClassName="max-h-60">
						<div className="p-1">
							{offers.map((offer, index) => (
								<button
									type="button"
									key={offer.text}
									id={`${listId}-${index}`}
									role="option"
									tabIndex={-1}
									aria-selected={index === active}
									className={cn(
										"flex w-full cursor-default items-baseline gap-3 rounded-md px-2 py-1.5 text-start text-sm",
										index === active && "bg-brand-soft",
									)}
									onClick={() => pick(offer)}
								>
									<span className="shrink-0 font-mono">{offer.text}</span>
									{offer.label !== undefined && (
										<span className="min-w-0 truncate" title={offer.label}>
											{offer.label}
										</span>
									)}
									{offer.hint !== undefined && offer.hint !== "" && (
										<span className="ms-auto shrink-0 whitespace-nowrap text-foreground-faint text-xs">
											{offer.hint}
										</span>
									)}
								</button>
							))}
						</div>
					</ScrollArea>
				</div>
			)}
		</div>
	);
	if (variant !== "field") {
		return expressionBox;
	}
	return (
		<FloatingField
			label={label}
			htmlFor={id}
			required={required}
			invalid={invalid}
			end={
				<FieldHelp
					label={label}
					description={[
						help,
						shown === undefined ? undefined : t`For example ${shown}.`,
						readOnly ? undefined : keys,
					]
						.filter(Boolean)
						.join(" ")}
				/>
			}
			below={
				<>
					<ExpressionProblems
						id={`${id}-check`}
						text={listed.text}
						problems={listed.problems}
						failure={listed.failure}
					/>
					{network !== undefined && (
						<ExpressionReference
							id={id}
							network={network}
							mode={mode}
							text={value}
							cursor={cursor}
							preview={preview}
							listed={listed.text === value ? listed.problems : undefined}
						/>
					)}
				</>
			}
		>
			{expressionBox}
		</FloatingField>
	);
}

// The problems' spans, from code points to the textarea's UTF-16 units.
function underlinesOf(
	text: string,
	problems: readonly ConstraintCheckProblem[],
): Underline[] {
	return problems.flatMap((problem) => {
		const span = spanOf(text, problem);
		return span === undefined ? [] : [{ ...span, severity: problem.severity }];
	});
}

// What the completion at the cursor draws on, read only while it needs it.
function useOfferSources(
	network: ExpressionNetwork | undefined,
	framework: string,
	mode: ExpressionMode,
	completion: Completion | undefined,
) {
	const open = completion !== undefined;
	const types = useQuery({
		...getListFrameworkComponentTypesQueryOptions(framework),
		enabled: open,
	}).data?.items;
	const tokenOf = (type: string | undefined) =>
		types?.find(({ component_type }) => component_type === type)?.url_token;
	const vocabulary = useQuery({
		...getGetFrameworkConstraintVocabularyQueryOptions(framework),
		enabled: open && mode === "constraint",
	}).data?.quantities;
	const measures = useQuery({
		...getGetFrameworkMeasuresQueryOptions(framework),
		enabled: open && mode === "derived",
	}).data;
	const completedType =
		completion !== undefined && "type" in completion
			? completion.type
			: undefined;
	const token = tokenOf(completedType);
	const fields = useQuery({
		...componentTypeQueryOptions(framework, token ?? ""),
		enabled: token !== undefined,
	}).data?.fields;
	const step =
		completion?.kind === "attribute" || completion?.kind === "key"
			? completion.step
			: undefined;
	const stepField =
		completion?.kind === "key"
			? fieldOfFilterKey(fields ?? [], step ?? "")
			: fields?.find(({ name }) => name === step);
	const target = step === undefined ? undefined : targetOf(stepField);
	const targetToken = tokenOf(target);
	const targetFields = useQuery({
		...componentTypeQueryOptions(framework, targetToken ?? ""),
		enabled: targetToken !== undefined,
	}).data?.fields;
	// Only a network holds rows, so a box given a framework alone offers no value.
	const valueToken =
		completion?.kind === "value" && network !== undefined ? token : undefined;
	const rows = useQuery({
		...referenceRowsQueryOptions(
			network?.project ?? "",
			network?.name ?? "",
			valueToken ?? "",
			network?.version_id ?? undefined,
		),
		enabled: valueToken !== undefined,
	}).data?.items;
	const key = completion?.kind === "value" ? completion.key : undefined;
	return useMemo(
		() => ({
			types: types?.map(({ component_type }) => component_type) ?? [],
			vocabulary: vocabulary ?? [],
			measures: measuresOf(measures),
			values:
				key === undefined || rows === undefined ? [] : heldValues(rows, key),
			fields,
			target,
			targetFields,
		}),
		[types, vocabulary, measures, key, rows, fields, target, targetFields],
	);
}

// The text with `offer` accepted, replacing no more than the token at the cursor.
function accepted(
	text: string,
	cursor: number,
	completion: Completion,
	offer: Offer,
): { text: string; cursor: number } {
	if (completion.kind === "value") {
		const quote = text[cursor];
		const atQuote =
			completion.quote === undefined && (quote === '"' || quote === "'");
		const held = atQuote ? { ...completion, quote } : completion;
		const from = atQuote ? cursor + 1 : cursor;
		// An unclosed quote runs to the end of the text, or to a later value's opening
		// quote, so the value is taken to end at the filter's next `,`, `]` or `)`, or
		// else with the words at the cursor.
		if (runsOn(text, from)) {
			const boundary = /[,\])]/u.exec(text.slice(from))?.index;
			const end =
				boundary === undefined
					? from +
						(SPACED_WORDS.exec(text.slice(from))?.[0].trimEnd().length ?? 0)
					: from + boundary;
			const head = accept(text.slice(0, end), from, held, offer.text);
			return { text: head.text + text.slice(end), cursor: head.cursor };
		}
		return accept(text, from, held, offer.text);
	}
	const after = text.slice(cursor).replace(WORDS, "");
	if (offer.insert?.endsWith(" ") && after.startsWith(" ")) {
		const next = accept(text, cursor, completion, offer.text);
		return { ...next, cursor: next.cursor + 1 };
	}
	return accept(text, cursor, completion, offer.insert ?? offer.text);
}

// A quoted value's typed prefix as the value it spells, so an escape still matches.
function decoded(completion: Completion | undefined): Completion | undefined {
	if (completion?.kind !== "value" || completion.quote === undefined) {
		return completion;
	}
	return { ...completion, typed: completion.typed.replace(/\\(.)/gu, "$1") };
}

// Whether the caret sits right after a filter's `in` or `not in`, whose list takes
// brackets. `in` also lexes as IN where it is a name (`].in`) or a value (`= in`); only
// after a key is it the keyword.
function afterIn(text: string, cursor: number): boolean {
	const before = text.slice(0, cursor);
	const tokens = tokenStream(before)
		.getTokens()
		.filter(
			({ type }) =>
				type !== ExpressionParser.EOF && type !== ExpressionParser.WS,
		);
	const last = tokens.at(-1);
	const negated = tokens.at(-2)?.type === ExpressionParser.NOT;
	return (
		last?.type === ExpressionParser.IN &&
		last.stop === [...before].length - 1 &&
		tokens.at(negated ? -3 : -2)?.type === ExpressionParser.WORD
	);
}

// The quoted value the caret is inside, if any, and whether it sits on its closing quote.
function quotedAt(
	text: string,
	cursor: number,
): { closingAt: boolean } | undefined {
	const at = [...text.slice(0, cursor)].length;
	const token = tokenStream(text)
		.getTokens()
		.find(
			({ type, start, stop }) =>
				(type === ExpressionParser.STRING && start < at && at <= stop) ||
				(type === ExpressionParser.OPEN_STRING && start < at),
		);
	if (token === undefined) return undefined;
	return {
		closingAt: token.type === ExpressionParser.STRING && at === token.stop,
	};
}

// Whether the quoted value at the cursor runs past its filter: unclosed, or closed by
// a later value's quote with the filter's `]` inside it.
function runsOn(text: string, cursor: number): boolean {
	const at = [...text.slice(0, cursor)].length;
	const token = tokenStream(text)
		.getTokens()
		.find(
			({ type, start, stop }) =>
				(type === ExpressionParser.STRING ||
					type === ExpressionParser.OPEN_STRING) &&
				start < at &&
				at <= stop + 1,
		);
	if (token === undefined) return false;
	if (token.type === ExpressionParser.OPEN_STRING) return true;
	return text.slice(cursor, utf16Offset(text, token.stop)).includes("]");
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
