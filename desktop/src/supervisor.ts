import { type ChildProcessByStdio, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

const CONFIG_ERROR_EXIT_CODE = 2;
export const ROOT_IN_USE_EXIT_CODE = 4;
// uvicorn's STARTUP_FAILURE.
const STARTUP_FAILURE_EXIT_CODE = 3;
const STDERR_TAIL_CHARACTERS = 8_192;
const ERROR_PREFIX = /^\S+: error: /;
// asyncio's wording for a failed bind, which uvicorn logs before it exits.
const PORT_TAKEN = /error while attempting to bind on address/;
const STARTUP_FAILED = /Application startup failed/;
const TRACEBACK_START = /Traceback \(most recent call last\):$/;
// An exception group's frame, as in `  | ` or `  +-+---- 1 ----`.
const GROUP_MARGIN = /^\s*[|+]/;
const GROUP_PREFIX = /^\s*\|\s?/;
// A traceback's closing line: the exception's qualified name, then its message.
const EXCEPTION_LINE = /^(?:[A-Za-z_]\w*\.)*[A-Za-z_]\w*(?:: (.*))?$/;
// uvicorn's `INFO:     …`, or the backend's `<date> <time> INFO <logger> …`.
const QUIET_LINE = /^(?:\S+ \S+ )?(?:DEBUG|INFO)\b/;

export interface BackendCommand {
	readonly command: string;
	readonly args: readonly string[];
	readonly env?: NodeJS.ProcessEnv;
	readonly cwd?: string;
}

/** The backend command that asks for this port, 0 for any. */
export type BackendLaunch = (port: number) => BackendCommand;

export interface BackendExit {
	readonly code: number | null;
	readonly signal: NodeJS.Signals | null;
}

export interface ReadyBackend {
	readonly url: string;
	readonly pid: number;
}

export type TrialStart =
	| { readonly outcome: "listening"; readonly backend: ReadyBackend }
	| { readonly outcome: "refused"; readonly error: Error }
	| { readonly outcome: "stopped" };

export interface SupervisorListener {
	ready(backend: ReadyBackend): void;
	crashed(exit: BackendExit, restartInMs: number): void;
	failed(error: Error): void;
}

/** Where the port the backend last listened on is kept, so a restart or the next launch
 * serves the same origin, and the web app keeps its browser storage. */
export interface PortMemory {
	recall(): number | undefined;
	remember(port: number): void;
}

export interface SupervisorOptions {
	/** One delay per restart in a row; once they are spent, the supervisor gives up. */
	readonly backoffMs: readonly number[];
	/** A backend that stayed up this long after listening starts the backoff afresh. */
	readonly stableAfterMs: number;
	readonly readyTimeoutMs: number;
	readonly stopTimeoutMs: number;
	readonly listener: SupervisorListener;
	readonly ports?: PortMemory;
	readonly output?: (stream: "stdout" | "stderr", text: string) => void;
}

export class RootInUseError extends Error {}

export class BackendStartError extends Error {
	/** Unset when the backend could not be spawned. */
	readonly exit: BackendExit | undefined;

	constructor(message: string, exit?: BackendExit) {
		super(message);
		this.exit = exit;
	}
}

export class BackendCrashedError extends Error {
	/** Whether the last launch was killed for not listening in time. */
	readonly timedOut: boolean;

	constructor(message: string, timedOut: boolean) {
		super(message);
		this.timedOut = timedOut;
	}
}

/** Not the message, whose detail can echo a database URL with its password. */
export function describeFailure(error: Error): string {
	const exit = error instanceof BackendStartError ? error.exit : undefined;
	return `The backend failed: ${error.constructor.name}${exit === undefined ? "" : ` (${describeExit(exit)})`}`;
}

/** An exit by which the backend refused its configuration, in its flags or its
 * lifespan, rather than crashed. */
export function isRefusalExit(exit: BackendExit | undefined): boolean {
	return (
		exit?.code === CONFIG_ERROR_EXIT_CODE ||
		exit?.code === STARTUP_FAILURE_EXIT_CODE
	);
}

type Backend = ChildProcessByStdio<Writable, Readable, Readable>;

/** Runs `tz-ps-conductor serve --stop-on-stdin-close`, or anything that keeps its
 * contract: listening on the port its launch asked for; one stdout line
 * `{"event": "listening", "url": …}` once it serves, or, when start-up fails, one
 * `{"event": "startup-failed", "reason": <error type>, "detail": <message>}` before the
 * exit; a clean exit when standard input
 * closes; exit code 2 when its configuration or flags are refused, which the same
 * start would repeat; exit code 4 when the storage root is held; and, when the port is taken, exit
 * code 3 after uvicorn's bind error on stderr, which retries once on any port. */
export class BackendSupervisor {
	readonly #commandFor: BackendLaunch;
	readonly #options: SupervisorOptions;
	#backend: Backend | undefined;
	#exited: Promise<void> | undefined;
	#restart: NodeJS.Timeout | undefined;
	#crashesInARow = 0;
	#stopping = false;
	#closed = false;
	#port = 0;
	#trial: ((result: TrialStart) => void) | undefined;

	constructor(commandFor: BackendLaunch, options: SupervisorOptions) {
		this.#commandFor = commandFor;
		this.#options = options;
	}

	/** Does nothing once closed. */
	start(): void {
		if (this.#closed) {
			return;
		}
		this.#stopping = false;
		this.#crashesInARow = 0;
		this.#port = this.#options.ports?.recall() ?? 0;
		this.#launch();
	}

	/** Starts as `start` does, but an exit before listening, with any code, settles the
	 * promise instead of reaching the listener, and is not restarted. Once the backend
	 * listens, it is supervised as after `start`. */
	startTrial(): Promise<TrialStart> {
		if (this.#closed) {
			return Promise.resolve({ outcome: "stopped" });
		}
		return new Promise((resolve) => {
			this.#trial = resolve;
			this.start();
		});
	}

	/** Stops the backend for good, so an apply still in progress cannot start it again. */
	async close(): Promise<void> {
		this.#closed = true;
		await this.stop();
	}

	async stop(): Promise<void> {
		this.#stopping = true;
		clearTimeout(this.#restart);
		const backend = this.#backend;
		const exited = this.#exited;
		if (backend === undefined || exited === undefined) {
			this.#settleTrial({ outcome: "stopped" });
			return;
		}
		backend.stdin.end();
		let timer: NodeJS.Timeout | undefined;
		const timedOut = new Promise<"timed out">((resolve) => {
			timer = setTimeout(resolve, this.#options.stopTimeoutMs, "timed out");
		});
		const outcome = await Promise.race([exited, timedOut]);
		clearTimeout(timer);
		if (outcome === "timed out") {
			backend.kill("SIGKILL");
			await exited;
		}
		this.#settleTrial({ outcome: "stopped" });
	}

	#settleTrial(result: TrialStart): boolean {
		const settle = this.#trial;
		this.#trial = undefined;
		settle?.(result);
		return settle !== undefined;
	}

	#launch(): void {
		const { listener, output, ports } = this.#options;
		const port = this.#port;
		const { command, args, env, cwd } = this.#commandFor(port);
		const backend = spawn(command, args, {
			env,
			cwd,
			stdio: ["pipe", "pipe", "pipe"],
			windowsHide: true,
		});
		this.#backend = backend;
		let readyAt: number | undefined;
		let stderr = "";
		const errors = new ErrorLineTracker();
		let failedToSpawn = false;
		let timedOut = false;

		// Closing stdin of a backend that has already exited raises EPIPE here, and an
		// unhandled stream error would take the whole app down.
		backend.stdin.on("error", () => {});

		const readyTimer = setTimeout(() => {
			timedOut = true;
			backend.kill("SIGKILL");
		}, this.#options.readyTimeoutMs);

		createInterface({ input: backend.stdout }).on("line", (line) => {
			output?.("stdout", `${line}\n`);
			if (readyAt !== undefined || !line.startsWith("{")) {
				return;
			}
			const detail = readStartupFailedDetail(line);
			if (detail !== undefined) {
				errors.report(detail);
				return;
			}
			const url = readListeningUrl(line);
			if (url !== undefined) {
				readyAt = Date.now();
				clearTimeout(readyTimer);
				this.#port = Number(new URL(url).port);
				if (this.#port !== port) {
					ports?.remember(this.#port);
				}
				const ready = { url, pid: backend.pid ?? 0 };
				listener.ready(ready);
				this.#settleTrial({ outcome: "listening", backend: ready });
			}
		});
		backend.stderr.setEncoding("utf8");
		backend.stderr.on("data", (text: string) => {
			output?.("stderr", text);
			stderr = (stderr + text).slice(-STDERR_TAIL_CHARACTERS);
			errors.feed(text);
		});

		backend.on("error", (error) => {
			if (backend.pid !== undefined || failedToSpawn) {
				return;
			}
			failedToSpawn = true;
			clearTimeout(readyTimer);
			this.#backend = undefined;
			const failure = new BackendStartError(
				`Could not start the backend ${command}: ${error.message}`,
			);
			if (!this.#settleTrial({ outcome: "refused", error: failure })) {
				listener.failed(failure);
			}
		});

		this.#exited = new Promise((resolve) => {
			backend.on("close", (code, signal) => {
				clearTimeout(readyTimer);
				if (this.#backend === backend) {
					this.#backend = undefined;
				}
				resolve();
				if (!this.#stopping && !failedToSpawn) {
					this.#handleExit(
						{ code, signal },
						readyAt,
						stderr,
						errors,
						port,
						timedOut,
					);
				}
			});
		});
	}

	#handleExit(
		exit: BackendExit,
		readyAt: number | undefined,
		stderr: string,
		errors: ErrorLineTracker,
		port: number,
		timedOut: boolean,
	): void {
		const { listener, backoffMs, stableAfterMs } = this.#options;
		if (
			readyAt === undefined &&
			port !== 0 &&
			exit.code === STARTUP_FAILURE_EXIT_CODE &&
			PORT_TAKEN.test(stderr)
		) {
			this.#port = 0;
			this.#launch();
			return;
		}
		if (readyAt === undefined && this.#trial !== undefined) {
			const reason =
				errors.reason() ||
				`The server stopped as it started, with ${describeExit(exit)}`;
			this.#settleTrial({
				outcome: "refused",
				error:
					exit.code === ROOT_IN_USE_EXIT_CODE
						? new RootInUseError(reason)
						: new BackendStartError(reason, exit),
			});
			return;
		}
		if (readyAt === undefined && exit.code === CONFIG_ERROR_EXIT_CODE) {
			listener.failed(new BackendStartError(errors.reason(), exit));
			return;
		}
		if (readyAt === undefined && exit.code === ROOT_IN_USE_EXIT_CODE) {
			listener.failed(new RootInUseError(errors.reason()));
			return;
		}
		if (readyAt !== undefined && Date.now() - readyAt >= stableAfterMs) {
			this.#crashesInARow = 0;
		}
		const delay = backoffMs[this.#crashesInARow];
		this.#crashesInARow += 1;
		if (delay === undefined) {
			const times = this.#crashesInARow === 1 ? "time" : "times";
			const reason = errors.reason();
			listener.failed(
				new BackendCrashedError(
					`The backend stopped ${this.#crashesInARow} ${times} in a row; the last exit was ${describeExit(exit)}${reason === "" ? "" : `: ${reason}`}`,
					timedOut,
				),
			);
			return;
		}
		listener.crashed(exit, delay);
		this.#restart = setTimeout(() => {
			if (!this.#stopping) {
				this.#launch();
			}
		}, delay);
	}
}

function readListeningUrl(line: string): string | undefined {
	let event: unknown;
	try {
		event = JSON.parse(line);
	} catch {
		return undefined;
	}
	if (
		typeof event === "object" &&
		event !== null &&
		"event" in event &&
		event.event === "listening" &&
		"url" in event &&
		typeof event.url === "string"
	) {
		return event.url;
	}
	return undefined;
}

function readStartupFailedDetail(line: string): string | undefined {
	let event: unknown;
	try {
		event = JSON.parse(line);
	} catch {
		return undefined;
	}
	if (
		typeof event === "object" &&
		event !== null &&
		"event" in event &&
		event.event === "startup-failed" &&
		"detail" in event &&
		typeof event.detail === "string"
	) {
		return event.detail;
	}
	return undefined;
}

/** The detail of a `startup-failed` event, when the backend sent one, is the reason. An
 * older backend sends none, so otherwise the reason is read from stderr: it tracks as
 * stderr streams in, so that the exception line survives the tail's cap. After
 * uvicorn's "Application startup failed", which says nothing, the reason is the
 * message of the last exception in a traceback before it, the innermost one of an
 * exception group. Otherwise it is the last line that is not DEBUG or INFO, and empty
 * when there is none. */
class ErrorLineTracker {
	#partial = "";
	#last = "";
	#inTraceback = false;
	#raised: string | undefined;
	#reported: string | undefined;

	report(detail: string): void {
		this.#reported = detail;
	}

	feed(text: string): void {
		const lines = (this.#partial + text).split(/\r?\n/);
		this.#partial = (lines.pop() ?? "").slice(-STDERR_TAIL_CHARACTERS);
		for (const line of lines) {
			this.#take(line);
		}
	}

	reason(): string {
		if (this.#reported !== undefined) {
			return this.#reported;
		}
		const last =
			this.#partial.trim() === "" || QUIET_LINE.test(this.#partial)
				? this.#last
				: this.#partial;
		if (STARTUP_FAILED.test(last) && this.#raised !== undefined) {
			return this.#raised;
		}
		return last.replace(ERROR_PREFIX, "");
	}

	#take(line: string): void {
		if (line.trim() === "") {
			return;
		}
		if (TRACEBACK_START.test(line)) {
			this.#inTraceback = true;
		} else if (this.#inTraceback) {
			this.#takeTraceback(line);
		}
		if (!QUIET_LINE.test(line)) {
			this.#last = line;
		}
	}

	/** Frames are indented; the exception's own line, which ends the traceback, is not,
	 * once an exception group's margin is taken off. */
	#takeTraceback(line: string): void {
		const unframed = GROUP_MARGIN.test(line)
			? line.replace(GROUP_PREFIX, "")
			: line;
		if (/^\s/.test(unframed) || unframed.startsWith("+")) {
			return;
		}
		const raised = EXCEPTION_LINE.exec(unframed);
		if (raised !== null) {
			this.#raised = raised[1] ?? unframed;
		}
		this.#inTraceback = false;
	}
}

function describeExit(exit: BackendExit): string {
	return exit.signal === null ? `code ${exit.code}` : `signal ${exit.signal}`;
}
