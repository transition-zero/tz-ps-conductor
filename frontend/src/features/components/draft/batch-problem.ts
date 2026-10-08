import type { Problem } from "#/features/forms/problem";
import { currentName, type Draft, type EntryKey } from "./draft";

export interface BatchRefusal {
	operation: number | undefined;
	entry: EntryKey;
	field: string | undefined;
	message: string;
}

interface MappedBatchProblem {
	refusals: BatchRefusal[];
	title?: string;
	form?: string;
}

const OPERATION = /^operations\[(\d+)\](?:\.([^.]+))?/;
const BODY_OPERATION = /^body\.operations\.(\d+)/;

// A location by type and name uses the type's singular name and the component's name
// after the batch, which may itself hold dots: `Bus.ES3.north.carrier`.
function byTypeAndName(
	location: string,
	draft: Draft,
	tokens: ReadonlyMap<string, string>,
): { entry: EntryKey; field: string } | undefined {
	const first = location.indexOf(".");
	const last = location.lastIndexOf(".");
	const type = tokens.get(location.slice(0, first));
	if (first === -1 || last <= first || type === undefined) {
		return undefined;
	}
	const name = location.slice(first + 1, last);
	const entry = draft.entries.find(
		(candidate) => candidate.type === type && currentName(candidate) === name,
	);
	return {
		entry: { type, name: entry?.name ?? name },
		field: location.slice(last + 1),
	};
}

function locate(
	location: string,
	sources: readonly EntryKey[],
	draft: Draft,
	tokens: ReadonlyMap<string, string>,
): Omit<BatchRefusal, "message"> | undefined {
	const match = OPERATION.exec(location) ?? BODY_OPERATION.exec(location);
	if (match === null) {
		const found = byTypeAndName(location, draft, tokens);
		return found === undefined ? undefined : { operation: undefined, ...found };
	}
	const operation = Number(match[1]);
	const entry = sources[operation];
	return entry === undefined
		? undefined
		: { operation, entry, field: match[2] };
}

// `sources[n]` is the entry operation n came from, as `toBatch` returns them; `tokens`
// maps each type's singular name to its url token.
export function mapBatchProblem(
	problem: Problem,
	sources: readonly EntryKey[],
	draft: Draft,
	tokens: ReadonlyMap<string, string>,
): MappedBatchProblem {
	const mapped: MappedBatchProblem = { refusals: [] };
	const errors = problem.errors?.length
		? problem.errors
		: [{ location: problem.detail, message: problem.detail }];
	for (const { location, message } of errors) {
		if (location === "body.title") {
			mapped.title ??= message;
			continue;
		}
		const found = locate(location, sources, draft, tokens);
		if (found === undefined) {
			mapped.form ??= message;
			continue;
		}
		mapped.refusals.push({ ...found, message });
	}
	return mapped;
}
