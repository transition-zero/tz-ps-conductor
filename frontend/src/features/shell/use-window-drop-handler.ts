import { useParentMatches } from "@tanstack/react-router";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useState,
} from "react";

export interface FileDrop {
	files: File[];
	// A dropped folder also shows in `files`; only its entry says it is a folder.
	entries: FileSystemEntry[];
}

export interface WindowDropHandler {
	// Undefined draws no overlay, though the drop still reaches `onDrop`.
	label: ReactNode | undefined;
	// Extensions in lower case. One file goes to the deepest handler that accepts it,
	// and is refused when none does; several files or a folder go to the deepest whole.
	accept: readonly string[];
	onDrop: (drop: FileDrop) => void;
	// Its capability is off: its extensions are left out of a refusal's wording, and a
	// file no other handler can word a refusal for reaches its `onDrop` to say why.
	off?: boolean;
	// Registered from inside a modal dialog: it takes drops over that dialog, which
	// every other handler gives way to.
	modal?: boolean;
}

interface Registration {
	depth: number;
	order: number;
	handler: WindowDropHandler;
}

export type WindowDropRegistry = Map<symbol, Registration>;

export const WindowDropContext = createContext<WindowDropRegistry | undefined>(
	undefined,
);

let registrations = 0;

/**
 * Registers a page's handler for files dropped on the window; the deepest route's
 * label is the overlay's. Undefined registers none.
 */
export function useWindowDropHandler(handler: WindowDropHandler | undefined) {
	const registry = useContext(WindowDropContext);
	if (registry === undefined)
		throw new Error("useWindowDropHandler needs a WindowDrop above it.");
	const depth = useParentMatches({ select: (matches) => matches.length });
	const [key] = useState(() => Symbol("window drop handler"));
	const [order] = useState(() => {
		registrations += 1;
		return registrations;
	});

	useEffect(() => {
		if (handler === undefined) registry.delete(key);
		else registry.set(key, { depth, order, handler });
	});
	useEffect(() => () => void registry.delete(key), [registry, key]);
}
