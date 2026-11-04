import { ArrowCounterClockwiseIcon } from "@phosphor-icons/react";
import {
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { Button } from "#/ui/components/button";

const STEPS = 20;
const NOTHING: readonly never[] = [];

export interface UndoHistory {
	canUndo: boolean;
	// Records the draft as it was before `change` writes it.
	undoable: (change: () => void) => void;
	undo: () => void;
}

// Whole drafts, so a change made any other way, a move to another scope or the draft
// emptying drops them: restoring one would silently take that change back too.
// `read` must return the very object `draft` is, so a change can be told apart from
// the one this history made.
export function useUndoHistory<T>(
	scope: string,
	draft: T | undefined,
	read: () => T | undefined,
	write: (draft: T | undefined) => void,
): UndoHistory {
	const [history, setHistory] = useState<{
		scope: string;
		past: readonly (T | undefined)[];
	}>({ scope, past: NOTHING });
	const past = history.scope === scope ? history.past : NOTHING;
	const store = useRef({ read, write });
	useLayoutEffect(() => {
		store.current = { read, write };
	});
	const made = useRef<{ draft: T | undefined }>(undefined);

	useEffect(() => {
		if (draft === undefined || draft !== made.current?.draft) {
			made.current = undefined;
			setHistory((current) =>
				current.past.length === 0 ? current : { scope, past: NOTHING },
			);
		}
	}, [draft, scope]);

	const undoable = useCallback(
		(change: () => void) => {
			const { read } = store.current;
			const before = read();
			change();
			const after = read();
			if (after === before) {
				return;
			}
			made.current = { draft: after };
			setHistory((current) => ({
				scope,
				past: [
					...(current.scope === scope ? current.past : NOTHING).slice(
						-(STEPS - 1),
					),
					before,
				],
			}));
		},
		[scope],
	);

	const undo = useCallback(() => {
		if (past.length === 0) {
			return;
		}
		const { read, write } = store.current;
		write(past.at(-1));
		made.current = { draft: read() };
		setHistory({ scope, past: past.slice(0, -1) });
	}, [past, scope]);

	return { canUndo: past.length > 0, undoable, undo };
}

export function UndoButton({ history }: { history: UndoHistory }) {
	return (
		<Button
			variant="outline"
			size="sm"
			disabled={!history.canUndo}
			onClick={history.undo}
		>
			<ArrowCounterClockwiseIcon data-icon="inline-start" />
			Undo
		</Button>
	);
}
