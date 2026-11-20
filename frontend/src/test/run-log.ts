import type { RunLogAttempt } from "@tz-ps-conductor/sdk/generated/model/runLogAttempt";
import type { RunLogLine } from "@tz-ps-conductor/sdk/generated/model/runLogLine";
import type { RunLogLineSource } from "@tz-ps-conductor/sdk/generated/model/runLogLineSource";
import { getGetRunLogMockHandler } from "@tz-ps-conductor/sdk/generated/runs/runs.msw";
import { server } from "./server";

// Answers as the API does: no `after` reads the last `limit` lines, and the log is
// complete once the run has ended and a page reaches its last line.
export class FakeLog {
	lines: (RunLogLine & { attempt: RunLogAttempt })[] = [];
	ended = false;
	reads: URLSearchParams[] = [];
	private seq = 0;
	private attempt: RunLogAttempt = { job_id: "job-1", attempt: 1, restart: 0 };

	write(
		texts: string[],
		source: RunLogLineSource = "solver",
	): FakeLog["lines"] {
		const written = texts.map((text) => {
			this.seq += 1;
			return {
				seq: this.seq,
				at: "2026-10-07T14:02:13Z",
				source,
				text,
				attempt: this.attempt,
			};
		});
		this.lines.push(...written);
		return written;
	}

	numbered(from: number, to: number) {
		return this.write(
			Array.from({ length: to - from + 1 }, (_, i) => `line ${from + i}`),
		);
	}

	retry(job_id: string, attempt: number) {
		this.attempt = { job_id, attempt, restart: 0 };
	}

	restart(marker: string) {
		const { attempt } = this;
		this.lines = this.lines.filter((line) => line.attempt !== attempt);
		this.attempt = { ...attempt, restart: attempt.restart + 1 };
		return this.write([marker], "conductor");
	}

	serve() {
		server.use(
			getGetRunLogMockHandler(({ request }) => {
				const params = new URL(request.url).searchParams;
				this.reads.push(params);
				const limit = Number(params.get("limit") ?? 1000);
				const after = params.get("after");
				const latest = this.lines.at(-1)?.attempt ?? null;
				const ofLatest = this.lines.filter((line) => line.attempt === latest);
				const page =
					after === null
						? ofLatest.slice(-limit)
						: ofLatest
								.filter((line) => line.seq > Number(after))
								.slice(0, limit);
				return {
					lines: page.map(({ attempt: _, ...line }) => line),
					next_after:
						page.at(-1)?.seq ?? (after === null ? null : Number(after)),
					complete: this.ended && (after === null || page.length < limit),
					attempt: latest,
				};
			}),
		);
		return this;
	}
}
