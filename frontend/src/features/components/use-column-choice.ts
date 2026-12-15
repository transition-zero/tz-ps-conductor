import { useMemo, useState } from "react";
import { isStatisticName } from "@/features/components/utils";

// The same key as the old app's, so a choice it saved carries over.
const storageKey = (framework: string, type: string) =>
	`conductor.columns.${framework}/${type}`;

interface Stored {
	names: Set<string>;
	// The old app's statistic columns dropped from it; written back with the names, so
	// every load works out again that they were there.
	dropped: string[];
}

// The old app's choices could name statistic columns, which no grid shows now.
function readChoice(key: string): Stored | undefined {
	try {
		const stored = localStorage.getItem(key);
		if (stored === null) return undefined;
		const parsed: unknown = JSON.parse(stored);
		if (!Array.isArray(parsed)) return undefined;
		const names = parsed.filter((item) => typeof item === "string");
		return {
			names: new Set(names.filter((name) => !isStatisticName(name))),
			dropped: names.filter(isStatisticName),
		};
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
	visible: Stored | undefined,
	outputs: ReadonlySet<string>,
): Stored | undefined {
	const solved = readChoice(key + LEGACY_SUFFIX);
	if (solved === undefined) return visible;
	const merged: Stored = {
		names:
			visible === undefined
				? solved.names
				: new Set([
						...visible.names,
						...[...solved.names].filter((name) => outputs.has(name)),
					]),
		dropped: [...solved.dropped, ...(visible?.dropped ?? [])],
	};
	if (writeChoice(key, new Set([...merged.names, ...merged.dropped]))) {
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
	const choice = waiting ? stored : merge(key, stored, outputs);
	return {
		key,
		visible: choice?.names,
		dropped: choice?.dropped ?? [],
		waiting,
		revealed: NONE,
	};
}

export interface OutputColumns {
	names: ReadonlySet<string>;
	known: boolean;
}

export interface ListedColumns {
	names: ReadonlySet<string>;
	identity: ReadonlySet<string>;
	isResult: (name: string) => boolean;
}

// The columns a person chose for a type in this browser, else `defaults`; `pinned`
// always shows. Choosing undefined goes back to the defaults. A revealed column shows
// beside the defaults without storing them as a choice the person never made. The fourth
// element is the choice as stored, undefined while there is none or it is set aside; the
// fifth is the choice as stored, set aside or not.
//
// A stored choice that named the old app's statistic columns drops them, and is none
// where nothing but identity columns (and Name) is left, and until `isIdentityColumn`
// is given, so it shows the defaults as a saved view of statistics alone is removed.
//
// Given `listed`, a choice that names an output the table does not list, and no listed
// input outside the identity columns, as Results stores, is set aside for `defaults`. A
// choice made `exactly`, as a view's, is stored as given. Otherwise one made while the
// choice is set aside keeps those outputs, and one left with no listed input outside the
// identity columns drops them, so it is not set aside again.
export function useColumnChoice(
	framework: string,
	type: string,
	defaults: ReadonlySet<string>,
	pinned: ReadonlySet<string>,
	outputs: OutputColumns,
	listed?: ListedColumns,
	isIdentityColumn?: (name: string) => boolean,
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
		const merged = merge(
			key,
			chosen.visible && { names: chosen.visible, dropped: chosen.dropped },
			names,
		);
		current = {
			...chosen,
			visible: merged?.names,
			dropped: merged?.dropped ?? [],
			waiting: false,
		};
		setChosen(current);
	}
	const { revealed } = current;
	const named = current.dropped.length > 0;
	const visible =
		current.visible !== undefined &&
		named &&
		(isIdentityColumn === undefined ||
			[...current.visible].every(
				(name) => name === "name" || isIdentityColumn(name),
			))
			? undefined
			: current.visible;
	const unlisted = (columns: ReadonlySet<string> | undefined) =>
		listed === undefined || columns === undefined
			? []
			: [...columns].filter(
					(name) => !listed.names.has(name) && listed.isResult(name),
				);
	const holdsInput = (columns: ReadonlySet<string>) =>
		listed === undefined ||
		[...columns].some(
			(name) => listed.names.has(name) && !listed.identity.has(name),
		);
	const setAside =
		visible !== undefined &&
		unlisted(visible).length > 0 &&
		!holdsInput(visible);
	const choose = (next: ReadonlySet<string> | undefined, exactly = false) => {
		let kept = next;
		if (next !== undefined && !exactly && listed !== undefined) {
			const results = new Set(unlisted(next));
			kept = !holdsInput(next)
				? new Set([...next].filter((name) => !results.has(name)))
				: setAside
					? new Set([...next, ...unlisted(visible)])
					: next;
		}
		// A waiting old key would add its outputs to the choice made here once they are
		// known, or come back as the whole choice when none is stored. Where the choice
		// could not be stored, the old key stays for the one that is.
		if (writeChoice(key, kept)) writeChoice(key + LEGACY_SUFFIX, undefined);
		setChosen({
			key,
			visible: kept && new Set(kept),
			dropped: [],
			waiting: false,
			revealed: NONE,
		});
	};
	const reveal = (column: string) => {
		if (visible !== undefined && !setAside)
			choose(new Set([...visible, column]));
		else setChosen({ ...current, revealed: new Set([...revealed, column]) });
	};
	const shown = setAside ? undefined : visible;
	const withPinned = useMemo(
		() => new Set([...(shown ?? defaults), ...revealed, ...pinned]),
		[shown, defaults, revealed, pinned],
	);
	return [withPinned, choose, reveal, shown, visible] as const;
}
