import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import type { LocatedMessage } from "@tz-ps-conductor/sdk/generated/model/locatedMessage";
import { buildPlace } from "@/features/networks/utils";
import { cn } from "@/lib/utils";
import { ScrollArea } from "@/ui/scroll-area";

function lineOf(message: LocatedMessage) {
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

/**
 * One list for an import's problems and for its warnings: both hold the same five
 * fields, and the place is read from three of them.
 */
export function ImportMessageList({
	messages,
	dropped = 0,
	className,
}: {
	messages: readonly LocatedMessage[];
	dropped?: number;
	className?: string;
}) {
	const { t } = useLingui();
	return (
		<>
			{/* Base UI takes a drag on a toast as a swipe that closes it, so a drag
			    inside this list would close the toast instead of scrolling it. */}
			<ScrollArea
				data-base-ui-swipe-ignore=""
				className="flex max-h-40 min-h-0 flex-col"
			>
				<ul className={cn("flex flex-col gap-0.5", className)}>
					{keyed(messages).map(({ key, line }) => (
						<li key={key} className="wrap-anywhere whitespace-pre-wrap">
							{line}
						</li>
					))}
				</ul>
			</ScrollArea>
			{dropped > 0 && (
				<span className="text-foreground-secondary">
					{t`${plural(dropped, {
						one: "# more warning was not kept; the server log holds it.",
						other:
							"# more warnings were not kept; the server log holds them all.",
					})}`}
				</span>
			)}
		</>
	);
}
