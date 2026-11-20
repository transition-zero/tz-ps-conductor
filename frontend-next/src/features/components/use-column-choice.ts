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

const NO_OUTPUTS: ReadonlySet<string> = new Set();

// The columns a person chose for a type in this browser, else `defaults`; `pinned`
// always shows. A choice that names none of `outputs` was made before the type had
// them, so they take their defaults. Choosing undefined goes back to the defaults.
export function useColumnChoice(
	framework: string,
	type: string,
	defaults: ReadonlySet<string>,
	pinned: ReadonlySet<string>,
	outputs: ReadonlySet<string> = NO_OUTPUTS,
) {
	const key = storageKey(framework, type);
	const [chosen, setChosen] = useState(() => ({
		key,
		visible: readChoice(key),
	}));
	let current = chosen.visible;
	if (chosen.key !== key) {
		current = readChoice(key);
		setChosen({ key, visible: current });
	}
	const choose = (visible: ReadonlySet<string> | undefined) => {
		writeChoice(key, visible);
		setChosen({ key, visible: visible && new Set(visible) });
	};
	const shown = current ?? defaults;
	const withPinned = useMemo(() => {
		const unaware =
			current !== undefined && ![...current].some((name) => outputs.has(name));
		return new Set([
			...shown,
			...pinned,
			...(unaware ? [...defaults].filter((name) => outputs.has(name)) : []),
		]);
	}, [current, shown, pinned, defaults, outputs]);
	return [withPinned, choose] as const;
}
