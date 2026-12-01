import { useMemo, useState } from "react";

// The same key as the old app's, so a choice it saved carries over.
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

function writeChoice(
	key: string,
	visible: ReadonlySet<string> | undefined,
): boolean {
	try {
		if (visible === undefined) localStorage.removeItem(key);
		else localStorage.setItem(key, JSON.stringify([...visible]));
		return true;
	} catch {
		// Full or blocked storage keeps the choice only while this type shows.
		return false;
	}
}

// The old app's solved grid once kept its own choice under this suffix. Its outputs join
// the type's one choice, and its inputs only where the type had no choice of its own,
// as the old app merged it.
const LEGACY_SUFFIX = "#solved";

// An earlier version kept a mark under this suffix beside the choice; nothing reads it.
const MARK_SUFFIX = "#outputs";

const NONE: ReadonlySet<string> = new Set();

function merge(
	key: string,
	visible: ReadonlySet<string> | undefined,
	outputs: ReadonlySet<string>,
) {
	const solved = readChoice(key + LEGACY_SUFFIX);
	if (solved === undefined) return visible;
	const merged =
		visible === undefined
			? solved
			: new Set([
					...visible,
					...[...solved].filter((name) => outputs.has(name)),
				]);
	if (writeChoice(key, merged)) {
		try {
			localStorage.removeItem(key + LEGACY_SUFFIX);
		} catch {
			// The old key is merged again on the next read.
		}
	}
	return merged;
}

function read(key: string, outputs: ReadonlySet<string>, known: boolean) {
	try {
		localStorage.removeItem(key + MARK_SUFFIX);
	} catch {
		// It is left for the next read.
	}
	const stored = readChoice(key);
	// `outputs` holds an expanded member only once the version's output values are in,
	// so merging earlier would drop one and delete the key. A version no solve wrote
	// never brings them, and keeps the key.
	const waiting =
		stored !== undefined &&
		!known &&
		readChoice(key + LEGACY_SUFFIX) !== undefined;
	const visible = waiting ? stored : merge(key, stored, outputs);
	return { key, visible, waiting, revealed: NONE };
}

export interface OutputColumns {
	names: ReadonlySet<string>;
	known: boolean;
}

// The columns a person chose for a type in this browser, else `defaults`; `pinned`
// always shows. Choosing undefined goes back to the defaults. A revealed column shows
// beside the defaults without storing them as a choice the person never made. The last
// element is the choice as stored, undefined while there is none.
export function useColumnChoice(
	framework: string,
	type: string,
	defaults: ReadonlySet<string>,
	pinned: ReadonlySet<string>,
	outputs: OutputColumns,
) {
	const key = storageKey(framework, type);
	const { names, known } = outputs;
	const [chosen, setChosen] = useState(() => read(key, names, known));
	let current = chosen;
	if (chosen.key !== key) {
		current = read(key, names, known);
		setChosen(current);
	} else if (chosen.waiting && known) {
		// Into the choice held here, which storage may have refused.
		current = {
			...chosen,
			visible: merge(key, chosen.visible, names),
			waiting: false,
		};
		setChosen(current);
	}
	const { visible, revealed } = current;
	const choose = (next: ReadonlySet<string> | undefined) => {
		writeChoice(key, next);
		// A waiting old key would add its outputs to the choice made here once they are
		// known, or come back as the whole choice when none is stored.
		writeChoice(key + LEGACY_SUFFIX, undefined);
		setChosen({
			key,
			visible: next && new Set(next),
			waiting: false,
			revealed: NONE,
		});
	};
	const reveal = (column: string) => {
		if (visible !== undefined) choose(new Set([...visible, column]));
		else setChosen({ ...current, revealed: new Set([...revealed, column]) });
	};
	const withPinned = useMemo(
		() => new Set([...(visible ?? defaults), ...revealed, ...pinned]),
		[visible, defaults, revealed, pinned],
	);
	return [withPinned, choose, reveal, visible] as const;
}
