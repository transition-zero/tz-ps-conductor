import { useRouter } from "@tanstack/react-router";
import {
	type RefObject,
	useCallback,
	useEffect,
	useEffectEvent,
	useRef,
} from "react";
import type { DraftRecord } from "@/features/drafts/record";
import { useInspector } from "@/features/inspector/use-inspector";
import { parseSelected, type Selection } from "@/features/map/selection";

export function useMapInspect({
	project,
	name,
	version,
	pinned,
	held,
	selected,
	section,
	onSelect,
}: {
	project: string;
	name: string;
	version: string;
	pinned?: string;
	held?: DraftRecord;
	selected?: string;
	section: RefObject<HTMLElement | null>;
	onSelect: (selected: string | undefined) => void;
}) {
	const openInspector = useInspector((state) => state.open);
	const inspecting = useInspector((state) => state.target !== null);
	const pane = useRef<HTMLDivElement | null>(null);
	const attachPane = useCallback((element: HTMLDivElement | null) => {
		pane.current = element;
		if (element === null) return;
		return () => {
			pane.current = null;
			const { target, close } = useInspector.getState();
			if (target?.container === element) close();
		};
	}, []);
	// An open the prompt holds takes the version drawn when it is confirmed.
	const latest = useRef({ version, held });
	useEffect(() => {
		latest.current = { version, held };
	}, [version, held]);
	// An open panel takes, and gives up, the held draft when the drawing does.
	useEffect(() => {
		const open = useInspector.getState().target;
		if (open !== null && open.container === pane.current && open.held !== held)
			openInspector({ ...open, version, held });
	}, [held, version, openInspector]);
	const show = (next: Selection) => {
		if (pane.current)
			openInspector({
				framework: "pypsa",
				type: next.type,
				component: next.name,
				project,
				name,
				version: latest.current.version,
				held: latest.current.held,
				pinned,
				container: pane.current,
				returnFocus: section.current ?? pane.current,
				onClose: () => {
					onSelect(undefined);
					section.current?.focus();
				},
			});
		const encoded = `${next.type}/${next.name}`;
		if (encoded !== selected) onSelect(encoded);
	};
	const inspect = (next: Selection) => {
		const { target, guard } = useInspector.getState();
		if (
			target?.container === pane.current &&
			target?.type === next.type &&
			target.component === next.name
		)
			show(next);
		else guard(() => show(next));
	};
	const history = useRouter({ warn: false })?.history;
	const traversed = useRef(false);
	useEffect(
		() =>
			history?.subscribe(({ action }) => {
				traversed.current = action.type !== "PUSH" && action.type !== "REPLACE";
			}),
		[history],
	);
	const reopen = useEffectEvent((linked: Selection | null) => {
		if (linked && useInspector.getState().target === null) inspect(linked);
	});
	useEffect(() => {
		if (!traversed.current) return;
		traversed.current = false;
		reopen(parseSelected(selected));
	}, [selected]);
	const followVersion = () => {
		const open = useInspector.getState().target;
		if (
			open?.project === project &&
			open.name === name &&
			open.version !== version
		)
			openInspector({ ...open, version });
	};
	const inspected = () =>
		useInspector.getState().target?.container === pane.current;
	return { pane, attachPane, inspect, inspecting, inspected, followVersion };
}
