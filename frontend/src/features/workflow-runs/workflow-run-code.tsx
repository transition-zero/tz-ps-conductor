import { useId } from "react";
import { CopyButton } from "#/features/runs/copy-button";

export function WorkflowRunCode({ code }: { code: string }) {
	const headingId = useId();
	const lines = code.replace(/\n$/, "").split("\n");
	return (
		<section
			aria-labelledby={headingId}
			className="flex min-h-0 min-w-0 flex-col rounded-md border bg-background"
		>
			<div className="flex items-center justify-between gap-2 border-b px-3 py-2">
				<h2 id={headingId} className="font-medium text-sm">
					Code
				</h2>
				<CopyButton text={code} failure="The code could not be copied." />
			</div>
			<pre className="min-h-0 flex-1 overflow-auto p-3 font-mono text-xs leading-5">
				<code className="table">
					{lines.map((line, index) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: a line of fixed text has no identity but its place.
						<span key={index} className="table-row">
							<span
								aria-hidden
								className="table-cell select-none pr-4 text-right text-muted-foreground"
							>
								{index + 1}
							</span>
							<span className="table-cell whitespace-pre">{line}</span>
						</span>
					))}
				</code>
			</pre>
		</section>
	);
}
