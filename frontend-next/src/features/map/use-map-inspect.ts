import { type RefObject, useCallback, useRef } from "react";
import { useInspector } from "@/features/inspector/use-inspector";
import type { Selection } from "@/features/map/selection";

export function useMapInspect({
	project,
	name,
	version,
	pinned,
	selected,
	section,
	onSelect,
}: {
	project: string;
	name: string;
	version: string;
	pinned?: string;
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
	const inspect = (next: Selection) => {
		if (pane.current)
			openInspector({
				project,
				name,
				version,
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
