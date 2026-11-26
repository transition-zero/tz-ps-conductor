import {
	highlight,
	type Span,
	type SyntaxKind,
} from "@tz-ps-conductor/sdk/expressions/highlight";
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

interface MarkedSpan extends Span {
	marked?: boolean;
	at: number;
}

/**
 * An expression coloured by token, as spans with no wrapper. `marked` are the offsets,
 * in UTF-16 units, of single characters drawn highlighted.
 */
export function ExpressionText({
	text,
	marked = [],
}: {
	text: string;
	marked?: readonly number[];
}) {
	const highlighted = useMemo(() => highlight(text), [text]);
	const spans = useMemo(
		() => markSpans(highlighted, marked),
		[highlighted, marked],
	);
	return (
		<>
			{spans.map(({ text: part, kind, marked: isMarked, at }) => (
				<span
					key={at}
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
