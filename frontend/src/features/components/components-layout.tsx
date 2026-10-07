import { useNavigate } from "@tanstack/react-router";
import {
	type ReactNode,
	useCallback,
	useEffect,
	useMemo,
	useState,
} from "react";
import type { BatchRefusal } from "./draft/batch-problem";
import { DraftBar } from "./draft-bar";
import {
	type CellTarget,
	type ComponentsEditor,
	ComponentsEditorContext,
} from "./editor-context";
import { useDraft } from "./use-draft";

export function ComponentsLayout({
	project,
	network,
	children,
}: {
	project: string;
	network: string;
	children: ReactNode;
}) {
	const navigate = useNavigate();
	const draft = useDraft(project, network);
	const [refused, setRefused] = useState<readonly BatchRefusal[]>([]);
	const [focus, setFocus] = useState<CellTarget>();

	useEffect(() => {
		if (draft === undefined) {
			setRefused([]);
		}
	}, [draft]);

	const clearRefusal = useCallback(
		(type: string, key: string, field?: string) =>
			setRefused((current) =>
				current.filter(
					(refusal) =>
						refusal.entry.type !== type ||
						refusal.entry.name !== key ||
						(field !== undefined && (refusal.field ?? "name") !== field),
				),
			),
		[],
	);

	const goTo = (refusal: BatchRefusal) => {
		setFocus({
			type: refusal.entry.type,
			key: refusal.entry.name,
			field: refusal.field ?? "name",
		});
		void navigate({
			to: "/projects/$project/networks/$name/components/$type",
			params: { project, name: network, type: refusal.entry.type },
		});
	};

	const editor = useMemo<ComponentsEditor>(
		() => ({ refusals: refused, clearRefusal, focus }),
		[refused, clearRefusal, focus],
	);

	return (
		<ComponentsEditorContext value={editor}>
			<div className="flex min-h-0 flex-1 flex-col">
				<DraftBar
					project={project}
					network={network}
					onRefused={setRefused}
					onGoTo={goTo}
				/>
				{children}
			</div>
		</ComponentsEditorContext>
	);
}
