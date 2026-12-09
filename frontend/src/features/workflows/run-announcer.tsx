import { useLingui } from "@lingui/react/macro";
import { useEffect, useRef, useState } from "react";
import { readPassNumber } from "@/features/workflows/statuses";
import { useEditor } from "@/features/workflows/use-editor";
import { useStatusWords } from "@/features/workflows/use-status-words";

/** Says, for a screen reader, how the shown run moves: each pass that ends, and its end. */
export function RunAnnouncer() {
	const { t } = useLingui();
	const words = useStatusWords();
	const { shown } = useEditor();
	const [message, setMessage] = useState("");
	const seen = useRef<{ run?: string; status?: string; passes: Set<string> }>({
		passes: new Set(),
	});
	const nodes = shown.nodes;
	const runId = shown.run?.id;
	useEffect(() => {
		if (nodes === undefined || runId === undefined) return;
		const held = seen.current;
		if (held.run !== runId) {
			// A run already shown when the page opened is not news.
			const isNew = held.run !== undefined;
			seen.current = {
				run: runId,
				status: nodes.status,
				passes: new Set(
					nodes.passes.map(
						(pass) => `${pass.loop_key}/${readPassNumber(pass)}:${pass.status}`,
					),
				),
			};
			if (isNew) setMessage(t`Run ${runId.slice(0, 6)} ${words(nodes.status)}`);
			return;
		}
		const said: string[] = [];
		for (const pass of nodes.passes) {
			const key = `${pass.loop_key}/${readPassNumber(pass)}:${pass.status}`;
			if (held.passes.has(key) || pass.status === "running") continue;
			held.passes.add(key);
			const number = readPassNumber(pass);
			said.push(t`Pass ${number} of ${pass.loop_key} ${words(pass.status)}`);
		}
		if (held.status !== nodes.status) {
			held.status = nodes.status;
			said.push(t`The run ${words(nodes.status)}`);
		}
		if (said.length > 0) setMessage(said.join(". "));
	}, [nodes, runId, t, words]);
	return (
		<div aria-live="polite" role="status" className="sr-only">
			{message}
		</div>
	);
}
