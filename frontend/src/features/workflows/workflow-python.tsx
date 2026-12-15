import { useEffect, useMemo, useRef } from "react";
import { PYTHON_TOKEN_CLASSES } from "@/features/workflows/constants";
import { listPythonTokens } from "@/features/workflows/python-tokens";
import { cn } from "@/lib/utils";
import { ScrollArea } from "@/ui/scroll-area";

// Two lines may read the same, so each is keyed by its text and how often it came before.
function listRows(code: string) {
	const seen = new Map<string, number>();
	return code
		.replace(/\n$/, "")
		.split("\n")
		.map((line, index) => {
			const count = seen.get(line) ?? 0;
			seen.set(line, count + 1);
			let offset = 0;
			const tokens = listPythonTokens(line).map((token) => {
				const at = offset;
				offset += token.text.length;
				return { ...token, at };
			});
			return { key: `${line}#${count}`, index, tokens };
		});
}

/**
 * Python, one highlighted line per row, in a scroll of its own that centres the first
 * marked line; the marked lines, first and last counted from 0.
 */
export function WorkflowPython({
	code,
	marked,
	className,
}: {
	code: string;
	marked?: [number, number];
	className?: string;
}) {
	const viewport = useRef<HTMLDivElement>(null);
	const first = useRef<HTMLDivElement>(null);
	const rows = useMemo(() => listRows(code), [code]);
	const start = marked?.[0];
	useEffect(() => {
		const area = viewport.current;
		const row = first.current;
		if (start === undefined || code === "" || !area || !row) return;
		const offset =
			row.getBoundingClientRect().top - area.getBoundingClientRect().top;
		area.scrollTop =
			area.scrollTop + offset - (area.clientHeight - row.offsetHeight) / 2;
	}, [start, code]);
	return (
		<ScrollArea
			orientation="both"
			viewportRef={viewport}
			className={cn("min-h-0 flex-1", className)}
		>
			<pre className="font-mono text-xs leading-relaxed text-foreground">
				{rows.map(({ key, index, tokens }) => {
					const isMarked =
						marked !== undefined && index >= marked[0] && index <= marked[1];
					return (
						<div
							key={key}
							ref={isMarked && index === start ? first : undefined}
							data-slot="code-line"
							data-marked={isMarked || undefined}
							className={cn(
								"min-h-5 border-s-2 border-transparent ps-3 pe-3.5 whitespace-pre",
								isMarked && "border-brand bg-brand-soft",
							)}
						>
							{tokens.map((token) => (
								<span
									key={token.at}
									className={PYTHON_TOKEN_CLASSES[token.kind]}
								>
									{token.text}
								</span>
							))}
						</div>
					);
				})}
			</pre>
		</ScrollArea>
	);
}
