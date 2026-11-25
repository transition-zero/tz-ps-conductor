import type { LocatedMessage } from "@tz-ps-conductor/sdk/generated/model/locatedMessage";
import type { Ref } from "react";
import { plural } from "#/lib/format-number";
import { ScrollArea } from "#/ui/components/scroll-area";

// A component name can hold a dot, and a message may name no component, so the place
// quotes the name rather than joining the three fields with dots.
function buildPlace({
	component_type,
	name,
	attribute,
}: LocatedMessage): string {
	const quoted = name === null ? null : `'${name}'`;
	return [component_type, quoted, attribute]
		.filter((part) => part !== null)
		.join(" ");
}

function lineOf(message: LocatedMessage): string {
	const place = buildPlace(message);
	return place === "" ? message.message : `${place}: ${message.message}`;
}

// Two messages can read the same.
function keyed(messages: readonly LocatedMessage[]) {
	const seen = new Map<string, number>();
	return messages.map((message) => {
		const line = lineOf(message);
		const seenBefore = seen.get(line) ?? 0;
		seen.set(line, seenBefore + 1);
		return { key: `${line}#${seenBefore}`, line };
	});
}

function droppedWords(dropped: number): string {
	return `${plural(dropped, "more warning")} ${dropped === 1 ? "was" : "were"} not kept; the server log holds ${dropped === 1 ? "it" : "them all"}.`;
}

// One list for an import's problems and for its warnings: both hold the same five
// fields, and the dotted place is read from three of them.
export function ImportMessageList({
	messages,
	dropped = 0,
	labelledBy,
	listRef,
}: {
	messages: readonly LocatedMessage[];
	dropped?: number;
	labelledBy?: string;
	listRef?: Ref<HTMLUListElement>;
}) {
	return (
		<>
			{/* The cap belongs on a flex column: the viewport is `size-full`, which
			    resolves to `auto` under a parent of no fixed height, so the root alone
			    would grow with the list instead of scrolling it. */}
			<ScrollArea className="flex max-h-40 min-h-0 flex-col">
				<ul
					ref={listRef}
					tabIndex={-1}
					aria-labelledby={labelledBy}
					className="list-disc break-words ps-4"
				>
					{keyed(messages).map(({ key, line }) => (
						<li key={key}>{line}</li>
					))}
				</ul>
			</ScrollArea>
			{dropped > 0 && <div>{droppedWords(dropped)}</div>}
		</>
	);
}
