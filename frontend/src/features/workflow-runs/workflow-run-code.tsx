import { CopyButton } from "#/features/runs/copy-button";
import { PageSection } from "#/ui/components/page-header";

export function WorkflowRunCode({ code }: { code: string }) {
	const lines = code.replace(/\n$/, "").split("\n");
	return (
		<PageSection
			title="Code"
			actions={
				<CopyButton
					text={code}
					failure="The code could not be copied."
					className="ms-auto"
				/>
			}
			className="min-h-0 min-w-0"
		>
			<pre
				// biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region must take focus to scroll by keyboard.
				tabIndex={0}
				className="min-h-0 flex-1 overflow-auto rounded-md border bg-background p-3 font-mono text-xs leading-5"
			>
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
		</PageSection>
	);
}
