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

const NONE: ReadonlySet<string> = new Set();

// The columns a person chose for a type in this browser, else `defaults`; `pinned`
// always shows. Choosing undefined goes back to the defaults. A revealed column shows
// beside the defaults without storing them as a choice the person never made.
export function useColumnChoice(
	framework: string,
	type: string,
	defaults: ReadonlySet<string>,
	pinned: ReadonlySet<string>,
) {
	const key = storageKey(framework, type);
	const [chosen, setChosen] = useState(() => ({
		key,
		visible: readChoice(key),
		revealed: NONE,
	}));
	let current = chosen.visible;
	let revealed = chosen.revealed;
	if (chosen.key !== key) {
		current = readChoice(key);
		revealed = NONE;
		setChosen({ key, visible: current, revealed });
	}
	const choose = (visible: ReadonlySet<string> | undefined) => {
		writeChoice(key, visible);
		setChosen({ key, visible: visible && new Set(visible), revealed: NONE });
	};
	const reveal = (column: string) => {
		if (current !== undefined) choose(new Set([...current, column]));
		else
			setChosen({
				key,
				visible: undefined,
				revealed: new Set([...revealed, column]),
			});
	};
	const shown = current ?? defaults;
	const withPinned = useMemo(
		() => new Set([...shown, ...revealed, ...pinned]),
		[shown, revealed, pinned],
	);
	return [withPinned, choose, reveal] as const;
}
