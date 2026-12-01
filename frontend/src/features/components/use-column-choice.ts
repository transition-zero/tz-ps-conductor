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

// Set beside the choice once it is made with the outputs in view; the choice itself
// stays the plain list the old app read.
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

// The old app's solved grid once kept its own choice under this suffix. Its outputs join
// the type's one choice, and its inputs only where the type had no choice of its own,
// as the old app merged it.
const LEGACY_SUFFIX = "#solved";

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
	const stored = readChoice(key);
	// `outputs` holds an expanded member only once the version's output values are in,
	// so merging earlier would drop one and delete the key. A version no solve wrote
	// never brings them, and keeps the key.
	const waiting =
		stored !== undefined &&
		!known &&
		readChoice(key + LEGACY_SUFFIX) !== undefined;
	const visible = waiting ? stored : merge(key, stored, outputs);
	// The old app removed a choice and left its mark, so a mark alone counts for nothing.
	return {
		key,
		visible,
		waiting,
		aware: visible !== undefined && readAware(key),
		revealed: NONE,
	};
}

export interface OutputColumns {
	names: ReadonlySet<string>;
	known: boolean;
	inView: boolean;
	defaultsFor: (inputs: ReadonlySet<string>) => readonly string[];
}

// The columns a person chose for a type in this browser, else `defaults`; `pinned`
// always shows. A choice never made with the outputs in view leaves them to their
// defaults beside the inputs it shows. Choosing undefined goes back to the defaults. A
// revealed column shows beside the defaults without storing them as a choice the person
// never made. The last element is the choice as stored, undefined while there is none.
export function useColumnChoice(
	framework: string,
	type: string,
	defaults: ReadonlySet<string>,
	pinned: ReadonlySet<string>,
	outputs: OutputColumns,
) {
	const key = storageKey(framework, type);
	const { names, known, inView, defaultsFor } = outputs;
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
	// The old app wrote the same key and always listed outputs, so a choice naming one
	// was made with them in view.
	const aware =
		current.aware ||
		(visible !== undefined && [...visible].some((name) => names.has(name)));
	const choose = (next: ReadonlySet<string> | undefined) => {
		const nextAware =
			next !== undefined && (aware || (inView && names.size > 0));
		// The outputs in `next` were only added as defaults, and writing them would make
		// the choice look made with them in view.
		const kept =
			next !== undefined && !inView && !aware
				? new Set([...next].filter((name) => !names.has(name)))
				: next;
		writeChoice(key, kept);
		// A waiting old key would come back as the whole choice on the next read.
		if (next === undefined) writeChoice(key + LEGACY_SUFFIX, undefined);
		writeAware(key, nextAware);
		setChosen({
			key,
			visible: kept && new Set(kept),
			// The old key, still stored, merges its outputs once they are known.
			waiting: current.waiting && next !== undefined,
			aware: nextAware,
			revealed: NONE,
		});
	};
	const reveal = (column: string) => {
		if (visible !== undefined) choose(new Set([...visible, column]));
		else setChosen({ ...current, revealed: new Set([...revealed, column]) });
	};
	const withPinned = useMemo(() => {
		if (visible === undefined) {
			return new Set([...defaults, ...revealed, ...pinned]);
		}
		const shown = new Set([...visible, ...revealed, ...pinned]);
		return aware ? shown : new Set([...shown, ...defaultsFor(shown)]);
	}, [visible, aware, defaults, revealed, pinned, defaultsFor]);
	return [withPinned, choose, reveal, visible] as const;
}
