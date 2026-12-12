import { useEffect, useRef } from "react";
import { PYTHON_TOKEN_CLASSES } from "@/features/workflows/constants";
import { listPythonTokens } from "@/features/workflows/python-tokens";
import { cn } from "@/lib/utils";

// Two lines may read the same, so each is keyed by its text and how often it came before.
function keyLines(lines: readonly string[]) {
	const seen = new Map<string, number>();
	return lines.map((line, index) => {
		const count = seen.get(line) ?? 0;
		seen.set(line, count + 1);
		return { line, key: `${line}#${count}`, index };
	});
}

/** Python, one highlighted line per row; the marked lines, first and last counted from 0. */
export function WorkflowPython({
	code,
	marked,
	className,
}: {
	code: string;
	marked?: [number, number];
	className?: string;
}) {
	const first = useRef<HTMLDivElement>(null);
	const start = marked?.[0];
	useEffect(() => {
		if (start !== undefined)
			first.current?.scrollIntoView?.({ block: "nearest" });
	}, [start]);
	return (
		<pre
			className={cn(
				"overflow-x-auto font-mono text-xs leading-relaxed text-foreground",
				className,
			)}
		>
			{keyLines(code.replace(/\n$/, "").split("\n")).map(
				({ line, key, index }) => {
					const isMarked =
						marked !== undefined && index >= marked[0] && index <= marked[1];
					let offset = 0;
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
							{listPythonTokens(line).map((token) => {
								const at = offset;
								offset += token.text.length;
								return (
									<span key={at} className={PYTHON_TOKEN_CLASSES[token.kind]}>
										{token.text}
									</span>
								);
							})}
						</div>
					);
				},
			)}
		</pre>
	);
}
