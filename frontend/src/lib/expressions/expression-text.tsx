import { cn } from "cn";
import { type ReactNode, useMemo } from "react";
import { highlight, type Span, type SyntaxKind } from "./highlight";

const COLOURS: Record<SyntaxKind, string> = {
	type: "text-syntax-type",
	function: "text-syntax-function",
	attribute: "text-syntax-attribute",
	value: "text-syntax-value",
	keyword: "text-syntax-keyword",
};

export interface Underline {
	start: number;
	end: number;
	severity?: "error" | "warning";
}

const MARKS = {
	error: "decoration-destructive",
	warning: "decoration-warning-accent",
};

/**
 * An expression coloured by class, as spans with no wrapper. `underlines` are ranges
 * in UTF-16 units; an empty one draws a blank at its start, and where two overlap the
 * error, then the earlier, is drawn. `marked` are the offsets, in the same units, of
 * single characters drawn highlighted.
 */
export function ExpressionText({
	text,
	underlines = [],
	marked = [],
}: {
	text: string;
	underlines?: readonly Underline[];
	marked?: readonly number[];
}) {
	const spans = useMemo(
		() => markSpans(highlight(text), marked),
		[text, marked],
	);
	if (underlines.length === 0) {
		return <>{spans.map(show)}</>;
	}
	return (
		<>
			{groups(spans, underlines).map(({ owner, spans: held }, index) =>
				owner === undefined ? (
					// biome-ignore lint/suspicious/noArrayIndexKey: the groups are positional
					<span key={index}>{held.map(show)}</span>
				) : (
					<span
						// biome-ignore lint/suspicious/noArrayIndexKey: the groups are positional
						key={index}
						data-testid="expression-underline"
						data-severity={underlines[owner]?.severity ?? "error"}
						className={cn(
							"underline decoration-2 decoration-wavy",
							MARKS[underlines[owner]?.severity ?? "error"],
						)}
					>
						{held.map(show)}
					</span>
				),
			)}
		</>
	);
}

interface MarkedSpan extends Span {
	marked?: boolean;
}

// Splits the spans so that each marked character is a span of its own.
function markSpans(spans: Span[], marked: readonly number[]): MarkedSpan[] {
	if (marked.length === 0) {
		return spans;
	}
	const out: MarkedSpan[] = [];
	let at = 0;
	for (const { text, kind } of spans) {
		let from = 0;
		for (let index = 0; index < text.length; index += 1) {
			if (marked.includes(at + index)) {
				if (index > from) {
					out.push({ text: text.slice(from, index), kind });
				}
				out.push({ text: text[index] as string, kind, marked: true });
				from = index + 1;
			}
		}
		if (from < text.length) {
			out.push({ text: text.slice(from), kind });
		}
		at += text.length;
	}
	return out;
}

function show({ text, kind, marked }: MarkedSpan, index: number): ReactNode {
	return (
		<span
			key={index}
			data-syntax={kind}
			data-bracket-match={marked || undefined}
			className={cn(
				kind !== undefined && COLOURS[kind],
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
}

// Cuts every span at the marks' edges, then joins neighbours the same mark owns.
function groups(spans: MarkedSpan[], marks: readonly Underline[]): Group[] {
	const out: Group[] = [];
	const add = (owner: number | undefined, span: MarkedSpan) => {
		const last = out[out.length - 1];
		if (last !== undefined && last.owner === owner) {
			last.spans.push(span);
		} else {
			out.push({ owner, spans: [span] });
		}
	};
	const blanks = (at: number) => {
		marks.forEach(({ start, end }, owner) => {
			if (start === end && start === at) {
				out.push({ owner, spans: [{ text: " ", kind: undefined }] });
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
	for (const { text, kind, marked } of spans) {
		let from = 0;
		const cuts = edges
			.map((edge) => edge - at)
			.filter((cut) => cut > 0 && cut < text.length)
			.sort((a, b) => a - b);
		for (const to of [...cuts, text.length]) {
			blanks(at + from);
			add(ownerAt(at + from), { text: text.slice(from, to), kind, marked });
			from = to;
		}
		at += text.length;
	}
	blanks(at);
	return out;
}
