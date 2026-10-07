import type { Problem } from "#/features/projects/problem";
import { currentName, type Draft, type EntryKey } from "./draft";

export interface BatchRefusal {
	location: string;
	entry: EntryKey;
	field: string | undefined;
	message: string;
}

export interface MappedBatchProblem {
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
): { entry: EntryKey; field: string | undefined } | undefined {
	const operation = OPERATION.exec(location) ?? BODY_OPERATION.exec(location);
	if (operation !== null) {
		const entry = sources[Number(operation[1])];
		return entry === undefined ? undefined : { entry, field: operation[2] };
	}
	return byTypeAndName(location, draft, tokens);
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
		mapped.refusals.push({
			location: OPERATION.exec(location)?.[0] ?? location,
			...found,
			message,
		});
	}
	return mapped;
}
