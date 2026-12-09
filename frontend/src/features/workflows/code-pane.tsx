import { useLingui } from "@lingui/react/macro";
import { useEffect, useMemo, useRef } from "react";
import { findStepLines } from "@/features/workflows/code-lines";
import { listIds } from "@/features/workflows/form";
import {
	listPythonTokens,
	type PythonTokenKind,
} from "@/features/workflows/python-tokens";
import { useEditor } from "@/features/workflows/use-editor";
import { useEditorStore } from "@/features/workflows/use-editor-store";
import { cn } from "@/lib/utils";

/** The Python module the draft generates, read only, with the selected step's lines marked. */
export function CodePane() {
	const { t } = useLingui();
	const { check, stored, name, form } = useEditor();
	const selectedId = useEditorStore((state) => state.selectedId);
	const marked = useRef<HTMLButtonElement>(null);
	const code = check.code ?? stored?.code ?? "";
	const lines = code.split("\n");
	const span =
		selectedId === undefined ? undefined : findStepLines(code, selectedId);
	// Each line a step's call covers, so a click on it selects the step.
	const owners = useMemo(() => {
		const held = new Map<number, string>();
		for (const id of listIds(form)) {
			const lines = findStepLines(code, id);
			if (lines === undefined) continue;
			for (let at = lines[0]; at <= lines[1]; at += 1) held.set(at, id);
		}
		return held;
	}, [code, form]);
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
					const owner = owners.get(index);
					const className = cn(
						"block min-h-5 w-full border-s-2 border-transparent ps-3 pe-3.5 text-start whitespace-pre",
						owner !== undefined && "cursor-pointer hover:bg-accent",
						isMarked &&
							"border-brand bg-brand-soft text-foreground hover:bg-brand-soft",
					);
					return owner === undefined ? (
						<div key={key} className={className}>
							<PythonLine line={line} />
						</div>
					) : (
						<button
							key={key}
							type="button"
							ref={isMarked && index === span?.[0] ? marked : undefined}
							className={className}
							onClick={() =>
								useEditorStore.setState({ selectedId: owner, focusId: owner })
							}
						>
							<PythonLine line={line} />
						</button>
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

const TOKEN_CLASS: Record<PythonTokenKind, string | undefined> = {
	comment: "text-foreground-faint italic",
	string: "text-syntax-value",
	number: "text-syntax-value",
	keyword: "text-syntax-keyword",
	type: "text-syntax-type",
	function: "text-syntax-function",
	attribute: "text-syntax-attribute",
	plain: undefined,
};

function PythonLine({ line }: { line: string }) {
	let offset = 0;
	return listPythonTokens(line).map((token) => {
		const key = offset;
		offset += token.text.length;
		return (
			<span key={key} className={TOKEN_CLASS[token.kind]}>
				{token.text}
			</span>
		);
	});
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
