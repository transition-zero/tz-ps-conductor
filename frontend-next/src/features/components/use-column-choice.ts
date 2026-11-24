import { useMemo, useState } from "react";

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
		return false;
	}
}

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
	} catch {}
}

const LEGACY_SUFFIX = "#solved";

const NONE: ReadonlySet<string> = new Set();

function read(key: string, outputs: ReadonlySet<string>, known: boolean) {
	let visible = readChoice(key);
	const solved = readChoice(key + LEGACY_SUFFIX);
	const waiting = solved !== undefined && visible !== undefined && !known;
	if (solved !== undefined && !waiting) {
		visible =
			visible === undefined
				? solved
				: new Set([
						...visible,
						...[...solved].filter((name) => outputs.has(name)),
					]);
		if (writeChoice(key, visible)) {
			try {
				localStorage.removeItem(key + LEGACY_SUFFIX);
			} catch {}
		}
	}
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
	if (chosen.key !== key || (chosen.waiting && known)) {
		current = read(key, names, known);
		setChosen(current);
	}
	const { visible, revealed } = current;
	const aware =
		current.aware ||
		(visible !== undefined && [...visible].some((name) => names.has(name)));
	const choose = (next: ReadonlySet<string> | undefined) => {
		const nextAware =
			next !== undefined && (aware || (inView && names.size > 0));
		const kept =
			next !== undefined && !inView && !aware
				? new Set([...next].filter((name) => !names.has(name)))
				: next;
		writeChoice(key, kept);
		writeAware(key, nextAware);
		setChosen({
			key,
			visible: kept && new Set(kept),
			waiting: false,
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
	return [withPinned, choose, reveal] as const;
}
