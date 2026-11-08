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

/**
 * An expression coloured by class, as spans with no wrapper. `underline` is a range in
 * UTF-16 units; an empty one draws a blank at its start.
 */
export function ExpressionText({
	text,
	underline,
}: {
	text: string;
	underline?: { start: number; end: number };
}) {
	const spans = useMemo(() => highlight(text), [text]);
	if (underline === undefined) {
		return <>{spans.map(show)}</>;
	}
	const { before, inside, after } = split(spans, underline);
	return (
		<>
			<span>{before.map(show)}</span>
			<span
				data-testid="expression-underline"
				className="underline decoration-2 decoration-destructive decoration-wavy"
			>
				{inside.length === 0 ? " " : inside.map(show)}
			</span>
			<span>{after.map(show)}</span>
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

function split(spans: Span[], { start, end }: { start: number; end: number }) {
	const parts: Record<"before" | "inside" | "after", Span[]> = {
		before: [],
		inside: [],
		after: [],
	};
	let at = 0;
	for (const { text, kind } of spans) {
		const cuts = [
			Math.max(0, Math.min(text.length, start - at)),
			Math.max(0, Math.min(text.length, end - at)),
		];
		const pieces = [
			["before", text.slice(0, cuts[0])],
			["inside", text.slice(cuts[0], cuts[1])],
			["after", text.slice(cuts[1])],
		] as const;
		for (const [part, piece] of pieces) {
			if (piece !== "") {
				parts[part].push({ text: piece, kind });
			}
		}
		at += text.length;
	}
	return parts;
}
