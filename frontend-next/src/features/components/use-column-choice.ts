import { useMemo, useState } from "react";

// The same key as frontend/'s, so a choice carries over when this app replaces it.
const storageKey = (framework: string, type: string) =>
	`conductor.columns.${framework}/${type}`;

function readChoice(key: string): Set<string> | undefined {
	try {
		const stored = localStorage.getItem(key);
		if (stored === null) return undefined;
		const parsed: unknown = JSON.parse(stored);
		return Array.isArray(parsed)
			? new Set(parsed.filter((item) => typeof item === "string"))
			: undefined;
	} catch {
		return undefined;
	}
}

function writeChoice(key: string, visible: ReadonlySet<string> | undefined) {
	try {
		if (visible === undefined) localStorage.removeItem(key);
		else localStorage.setItem(key, JSON.stringify([...visible]));
	} catch {
		// Full or blocked storage keeps the choice only while this type shows.
	}
}

// Set beside the choice once it is made with the outputs in view; the choice itself
// stays the plain list frontend/ reads.
const OUTPUTS_SUFFIX = "#outputs";

function readAware(key: string): boolean {
	try {
		return localStorage.getItem(key + OUTPUTS_SUFFIX) !== null;
	} catch {
		return false;
	}
}

function writeAware(key: string, aware: boolean) {
	try {
		if (aware) localStorage.setItem(key + OUTPUTS_SUFFIX, "true");
		else localStorage.removeItem(key + OUTPUTS_SUFFIX);
	} catch {
		// As for the choice itself.
	}
}

const NONE: ReadonlySet<string> = new Set();

const read = (key: string) => ({
	key,
	visible: readChoice(key),
	aware: readAware(key),
	revealed: NONE,
});

// The columns a person chose for a type in this browser, else `defaults`; `pinned`
// always shows. A choice never made with `outputs` in view leaves them to `defaults`.
// Choosing undefined goes back to the defaults. A revealed column shows beside the
// defaults without storing them as a choice the person never made.
export function useColumnChoice(
	framework: string,
	type: string,
	defaults: ReadonlySet<string>,
	pinned: ReadonlySet<string>,
	outputs: ReadonlySet<string> = NONE,
	outputsInView = false,
) {
	const key = storageKey(framework, type);
	const [chosen, setChosen] = useState(() => read(key));
	let current = chosen;
	if (chosen.key !== key) {
		current = read(key);
		setChosen(current);
	}
	const { visible, revealed } = current;
	// frontend/ writes the same key and always lists outputs, so a choice naming one
	// was made with them in view.
	const aware =
		current.aware ||
		(visible !== undefined && [...visible].some((name) => outputs.has(name)));
	const choose = (next: ReadonlySet<string> | undefined) => {
		const nextAware =
			next !== undefined && (aware || (outputsInView && outputs.size > 0));
		writeChoice(key, next);
		writeAware(key, nextAware);
		setChosen({
			key,
			visible: next && new Set(next),
			aware: nextAware,
			revealed: NONE,
		});
	};
	const reveal = (column: string) => {
		if (visible !== undefined) choose(new Set([...visible, column]));
		else setChosen({ ...current, revealed: new Set([...revealed, column]) });
	};
	const shown = visible ?? defaults;
	const withPinned = useMemo(
		() =>
			new Set([
				...shown,
				...revealed,
				...pinned,
				...(visible !== undefined && !aware
					? [...defaults].filter((name) => outputs.has(name))
					: []),
			]),
		[visible, aware, shown, revealed, pinned, defaults, outputs],
	);
	return [withPinned, choose, reveal] as const;
}
