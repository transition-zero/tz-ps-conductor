import type { RunLogAttempt } from "@tz-ps-conductor/sdk/generated/model";
import { getRunLog } from "@tz-ps-conductor/sdk/generated/runs/runs";

export interface SolveSearch {
	run?: string;
}

export function readSolveSearch(search: Record<string, unknown>): SolveSearch {
	const { run } = search;
	return typeof run === "string" || typeof run === "number"
		? { run: String(run) }
		: {};
}

const DOWNLOAD_PAGE = 10_000;

/** The key of a log page's attempt: a restart of the same attempt is another key. */
export const attemptKey = (attempt: RunLogAttempt | null) =>
	attempt === null
		? ""
		: `${attempt.job_id}/${attempt.attempt}/${attempt.restart}`;

/**
 * Reads a run's whole log, page by page from its first line. When the attempt
 * changes part way, the lines read are another attempt's, so it starts again.
 */
export async function readWholeLog(id: string): Promise<string> {
	let texts: string[] = [];
	let after = 0;
	let attempt: string | undefined;
	for (;;) {
		const page = await getRunLog(id, { after, limit: DOWNLOAD_PAGE });
		const key = attemptKey(page.attempt);
		if (attempt !== undefined && key !== attempt) {
			attempt = undefined;
			texts = [];
			after = 0;
			continue;
		}
		attempt = key;
		texts.push(...page.lines.map((line) => line.text));
		if (page.lines.length < DOWNLOAD_PAGE) return texts.join("\n");
		after = page.next_after ?? after;
	}
}
