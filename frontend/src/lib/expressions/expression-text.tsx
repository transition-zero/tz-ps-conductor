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
 * error, then the earlier, is drawn.
 */
export function ExpressionText({
	text,
	underlines = [],
}: {
	text: string;
	underlines?: readonly Underline[];
}) {
	const spans = useMemo(() => highlight(text), [text]);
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

function show({ text, kind }: Span, index: number): ReactNode {
	return (
		<span
			key={index}
			data-syntax={kind}
			className={cn(kind !== undefined && COLOURS[kind])}
		>
			{text}
		</span>
	);
}

interface Group {
	owner: number | undefined;
	spans: Span[];
}

// Cuts every span at the marks' edges, then joins neighbours the same mark owns.
function groups(spans: Span[], marks: readonly Underline[]): Group[] {
	const out: Group[] = [];
	const add = (owner: number | undefined, span: Span) => {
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
	for (const { text, kind } of spans) {
		let from = 0;
		const cuts = edges
			.map((edge) => edge - at)
			.filter((cut) => cut > 0 && cut < text.length)
			.sort((a, b) => a - b);
		for (const to of [...cuts, text.length]) {
			blanks(at + from);
			add(ownerAt(at + from), { text: text.slice(from, to), kind });
			from = to;
		}
		at += text.length;
	}
	blanks(at);
	return out;
}
