import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef } from "react";
import { findStepLines } from "@/features/workflows/code-lines";
import { useEditor } from "@/features/workflows/use-editor";
import { useEditorStore } from "@/features/workflows/use-editor-store";
import { cn } from "@/lib/utils";

/** The Python module the draft generates, read only, with the selected step's lines marked. */
export function CodePane() {
	const { t } = useLingui();
	const { check, stored, name } = useEditor();
	const selectedId = useEditorStore((state) => state.selectedId);
	const marked = useRef<HTMLDivElement>(null);
	const code = check.code ?? stored?.code ?? "";
	const lines = code.split("\n");
	const span =
		selectedId === undefined ? undefined : findStepLines(code, selectedId);
	const file = `${name.replaceAll("-", "_")}.py`;
	const version = stored?.version.version_number;
	useEffect(() => {
		if (selectedId !== undefined)
			marked.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
	}, [selectedId]);
	return (
		<div className="grid gap-3">
			<div className="flex items-center gap-2 text-xs text-foreground-faint">
				<span className="font-mono">{file}</span>
				<span>
					{check.isCodeCurrent
						? t`· the draft as it stands`
						: version === undefined
							? t`· not checked yet`
							: t`· as last checked`}
				</span>
				<span className="grow" />
				<span>{t`Read only`}</span>
			</div>
			<pre className="-mx-3.5 overflow-x-auto font-mono text-xs leading-relaxed text-foreground-secondary">
				{keyLines(lines).map(({ line, key, index }) => {
					const isMarked =
						span !== undefined && index >= span[0] && index <= span[1];
					return (
						<div
							key={key}
							ref={isMarked && index === span?.[0] ? marked : undefined}
							className={cn(
								"min-h-5 border-s-2 border-transparent ps-3 pe-3.5 whitespace-pre",
								isMarked && "border-brand bg-brand-soft text-foreground",
							)}
						>
							{line}
						</div>
					);
				})}
			</pre>
			{check.refusal != null && (
				<div className="rounded-lg border bg-popover px-3 py-2 text-xs text-foreground-secondary">
					{t`The draft has a problem, so this is the code of the last draft that passed. It updates when the check passes.`}
				</div>
			)}
		</div>
	);
}

// Two lines may read the same, so each copy is keyed by its text and its count.
function keyLines(lines: readonly string[]) {
	const seen = new Map<string, number>();
	return lines.map((line, index) => {
		const count = seen.get(line) ?? 0;
		seen.set(line, count + 1);
		return { line, key: `${line}#${count}`, index };
	});
}
