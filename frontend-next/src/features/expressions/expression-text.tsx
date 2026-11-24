import {
	highlight,
	type Span,
	type SyntaxKind,
} from "@tz-ps-conductor/sdk/expressions/highlight";
import type { Range } from "@tz-ps-conductor/sdk/expressions/position";
import { type ReactNode, useMemo } from "react";
import { cn } from "@/lib/utils";

// Ported from frontend/src/lib/expressions/expression-text.tsx; the colours are this
// tree's syntax tokens.

const COLOURS: Record<SyntaxKind, string> = {
	type: "text-syntax-type",
	function: "text-syntax-function",
	attribute: "text-syntax-attribute",
	value: "text-syntax-value",
	keyword: "text-syntax-keyword",
};

export interface Underline extends Range {
	severity?: "error" | "warning";
}

const MARKS = {
	error: "decoration-destructive",
	warning: "decoration-warning",
};

/**
 * An expression coloured by class, as spans with no wrapper. `underlines` are ranges
 * in UTF-16 units; an empty one draws a blank at its start, and where two overlap the
 * error, then the earlier, is drawn. `marked` are the offsets, in the same units, of
 * single characters drawn highlighted. `unknown` are the ranges of names drawn in the
 * error colour in place of their class's.
 */
export function ExpressionText({
	text,
	underlines = [],
	marked = [],
	unknown = [],
}: {
	text: string;
	underlines?: readonly Underline[];
	marked?: readonly number[];
	unknown?: readonly Range[];
}) {
	const spans = useMemo(
		() => markSpans(markUnknown(highlight(text), unknown), marked),
		[text, marked, unknown],
	);
	if (underlines.length === 0) {
		return <>{keyed(spans).map(show)}</>;
	}
	return (
		<>
			{groups(spans, underlines).map(({ owner, spans: held, at }) =>
				owner === undefined ? (
					<span key={at}>{keyed(held, at).map(show)}</span>
				) : (
					<span
						key={at}
						data-severity={underlines[owner]?.severity ?? "error"}
						className={cn(
							"underline decoration-2 decoration-wavy underline-offset-3",
							MARKS[underlines[owner]?.severity ?? "error"],
						)}
					>
						{keyed(held, at).map(show)}
					</span>
				),
			)}
		</>
	);
}

interface MarkedSpan extends Span {
	marked?: boolean;
	unknown?: boolean;
}

// The spans are positional, so each is keyed by its offset in the text.
function keyed(spans: MarkedSpan[], from = 0) {
	let at = from;
	return spans.map((span) => {
		const held = { ...span, at };
		at += span.text.length;
		return held;
	});
}

function markUnknown(spans: Span[], ranges: readonly Range[]): MarkedSpan[] {
	if (ranges.length === 0) {
		return spans;
	}
	const out: MarkedSpan[] = [];
	let at = 0;
	for (const span of spans) {
		const cuts = ranges
			.flatMap(({ start, end }) => [start - at, end - at])
			.filter((cut) => cut > 0 && cut < span.text.length)
			.sort((a, b) => a - b);
		let from = 0;
		for (const to of [...new Set(cuts), span.text.length]) {
			const unknown = ranges.some(
				({ start, end }) => start <= at + from && at + from < end,
			);
			out.push({
				text: span.text.slice(from, to),
				kind: span.kind,
				...(unknown ? { unknown } : {}),
			});
			from = to;
		}
		at += span.text.length;
	}
	return out;
}

// Splits the spans so that each marked character is a span of its own.
function markSpans(
	spans: MarkedSpan[],
	marked: readonly number[],
): MarkedSpan[] {
	if (marked.length === 0) {
		return spans;
	}
	const out: MarkedSpan[] = [];
	let at = 0;
	for (const span of spans) {
		const { text } = span;
		let from = 0;
		for (let index = 0; index < text.length; index += 1) {
			if (marked.includes(at + index)) {
				if (index > from) {
					out.push({ ...span, text: text.slice(from, index) });
				}
				out.push({ ...span, text: text[index] as string, marked: true });
				from = index + 1;
			}
		}
		if (from < text.length) {
			out.push({ ...span, text: text.slice(from) });
		}
		at += text.length;
	}
	return out;
}

function show({
	text,
	kind,
	marked,
	unknown,
	at,
}: MarkedSpan & { at: number }): ReactNode {
	return (
		<span
			key={at}
			data-syntax={kind}
			data-unknown={unknown || undefined}
			data-bracket-match={marked || undefined}
			className={cn(
				unknown ? "text-destructive" : kind !== undefined && COLOURS[kind],
				marked && "rounded-xs bg-foreground/20",
			)}
		>
			{text}
		</span>
	);
}

interface Group {
	owner: number | undefined;
	spans: MarkedSpan[];
	at: number;
}

// Cuts every span at the marks' edges, then joins neighbours the same mark owns.
function groups(spans: MarkedSpan[], marks: readonly Underline[]): Group[] {
	const out: Group[] = [];
	const add = (owner: number | undefined, span: MarkedSpan, at: number) => {
		const last = out[out.length - 1];
		if (last !== undefined && last.owner === owner) {
			last.spans.push(span);
		} else {
			out.push({ owner, spans: [span], at });
		}
	};
	const blanks = (at: number) => {
		marks.forEach(({ start, end }, owner) => {
			if (start === end && start === at) {
				out.push({
					owner,
					spans: [{ text: " ", kind: undefined }],
					at: -1 - at,
				});
			}
		});
	};
	const ownerAt = (at: number) => {
		let found: number | undefined;
		marks.forEach(({ start, end, severity }, owner) => {
			if (start <= at && at < end) {
				const held = found === undefined ? undefined : marks[found];
				if (
					held === undefined ||
					(held.severity === "warning" && severity !== "warning")
				) {
					found = owner;
				}
			}
		});
		return found;
	};
	const edges = [...new Set(marks.flatMap(({ start, end }) => [start, end]))];
	let at = 0;
	for (const span of spans) {
		const { text } = span;
		let from = 0;
		const cuts = edges
			.map((edge) => edge - at)
			.filter((cut) => cut > 0 && cut < text.length)
			.sort((a, b) => a - b);
		for (const to of [...cuts, text.length]) {
			blanks(at + from);
			add(
				ownerAt(at + from),
				{ ...span, text: text.slice(from, to) },
				at + from,
			);
			from = to;
		}
		at += text.length;
	}
	blanks(at);
	return out;
}
