import {
	highlight,
	type Span,
	type SyntaxKind,
} from "@tz-ps-conductor/sdk/expressions/highlight";
import type { Range } from "@tz-ps-conductor/sdk/expressions/position";
import type { ProblemSeverity } from "@tz-ps-conductor/sdk/generated/model";
import { useMemo } from "react";
import { cn } from "@/lib/utils";

// Names take the text's own colour; a value is a string or a number by its first character.
const colourOf = (kind: SyntaxKind | undefined, text: string) => {
	if (kind === "function") return "text-syntax-function";
	if (kind === "keyword") return "text-syntax-keyword";
	if (kind === "value") {
		return /^["']/u.test(text) ? "text-syntax-string" : "text-syntax-number";
	}
	return undefined;
};

const UNDERLINES: Record<ProblemSeverity, string> = {
	error: "decoration-wavy decoration-destructive",
	warning: "decoration-dotted decoration-warning",
};

// An empty span's mark: drawn under the gap, adding no character the textarea lacks.
const MARKS: Record<ProblemSeverity, string> = {
	error: "border-destructive border-b-2",
	warning: "border-warning border-b-2 border-dotted",
};

/** A problem's span, in UTF-16 units. */
export interface Underline extends Range {
	severity: ProblemSeverity;
}

interface MarkedSpan extends Span {
	marked?: boolean;
	at: number;
}

interface Group {
	owner: number | undefined;
	spans: MarkedSpan[];
	key: string;
	/** An empty underline's mark, which holds no text. */
	blank?: true;
}

/**
 * An expression coloured by token, as spans with no wrapper. `marked` are the offsets,
 * in UTF-16 units, of single characters drawn highlighted. An empty underline draws a
 * blank at its start; where two overlap, the error, then the earlier, is drawn.
 */
export function ExpressionText({
	text,
	marked = [],
	underlines = [],
}: {
	text: string;
	marked?: readonly number[];
	underlines?: readonly Underline[];
}) {
	const highlighted = useMemo(() => highlight(text), [text]);
	const groups = useMemo(
		() => groupsOf(markSpans(highlighted, marked), underlines),
		[highlighted, marked, underlines],
	);
	return (
		<>
			{groups.map(({ owner, spans, key, blank }) => {
				const severity =
					owner === undefined ? undefined : underlines[owner]?.severity;
				if (blank && severity !== undefined) {
					return (
						<span key={key} data-severity={severity} className="relative">
							<span
								className={cn(
									"absolute start-0 top-full block w-1.5",
									MARKS[severity],
								)}
							/>
						</span>
					);
				}
				return (
					<span
						key={key}
						data-severity={severity}
						className={cn(
							severity !== undefined &&
								"underline decoration-2 underline-offset-3",
							severity !== undefined && UNDERLINES[severity],
						)}
					>
						{spans.map(({ text: part, kind, marked: isMarked, at: from }) => (
							<span
								key={from}
								data-syntax={kind}
								data-bracket-match={isMarked || undefined}
								className={cn(
									colourOf(kind, part),
									isMarked && "rounded-xs bg-foreground/20",
								)}
							>
								{part}
							</span>
						))}
					</span>
				);
			})}
		</>
	);
}

// Splits the spans so that each marked character is a span of its own, keyed by its
// offset, as the spans are positional.
function markSpans(spans: Span[], marked: readonly number[]): MarkedSpan[] {
	const out: MarkedSpan[] = [];
	let at = 0;
	for (const span of spans) {
		const { text } = span;
		let from = 0;
		for (let index = 0; index < text.length; index += 1) {
			if (marked.includes(at + index)) {
				if (index > from) {
					out.push({ ...span, text: text.slice(from, index), at: at + from });
				}
				out.push({
					...span,
					text: text[index] as string,
					marked: true,
					at: at + index,
				});
				from = index + 1;
			}
		}
		if (from < text.length) {
			out.push({ ...span, text: text.slice(from), at: at + from });
		}
		at += text.length;
	}
	return out;
}

// Cuts every span at the underlines' edges, then joins neighbours the same underline owns.
function groupsOf(
	spans: MarkedSpan[],
	underlines: readonly Underline[],
): Group[] {
	const out: Group[] = [];
	const add = (owner: number | undefined, span: MarkedSpan) => {
		const last = out.at(-1);
		if (last !== undefined && last.owner === owner) {
			last.spans.push(span);
		} else {
			out.push({ owner, spans: [span], key: `${span.at}` });
		}
	};
	const blanks = (at: number) => {
		underlines.forEach(({ start, end }, owner) => {
			if (start === end && start === at) {
				out.push({
					owner,
					spans: [],
					key: `blank-${owner}-${at}`,
					blank: true,
				});
			}
		});
	};
	const ownerAt = (at: number) => {
		let found: number | undefined;
		underlines.forEach(({ start, end, severity }, owner) => {
			if (start <= at && at < end) {
				const held = found === undefined ? undefined : underlines[found];
				if (
					held === undefined ||
					(held.severity === "warning" && severity === "error")
				) {
					found = owner;
				}
			}
		});
		return found;
	};
	const edges = [
		...new Set(underlines.flatMap(({ start, end }) => [start, end])),
	];
	for (const span of spans) {
		const { text, at } = span;
		const cuts = edges
			.map((edge) => edge - at)
			.filter((cut) => cut > 0 && cut < text.length)
			.sort((a, b) => a - b);
		let from = 0;
		for (const to of [...cuts, text.length]) {
			blanks(at + from);
			add(ownerAt(at + from), {
				...span,
				text: text.slice(from, to),
				at: at + from,
			});
			from = to;
		}
	}
	blanks(spans.reduce((length, { text }) => length + text.length, 0));
	return out;
}
