const BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "/api";

export class ApiError<TBody = unknown> extends Error {
	constructor(
		readonly status: number,
		readonly body: TBody,
	) {
		super(`Request failed with status ${status}`);
		this.name = "ApiError";
	}
}

export function apiUrl(path: string): string {
	return `${BASE_URL}${path}`;
}

// Orval reads this name off the mutator and types every generated hook's TError
// with it. Without it they declare the problem document itself, which is what a
// rejection carries under `body` rather than what it is.
export type ErrorType<TBody> = ApiError<TBody>;

export async function customFetch<T>(
	url: string,
	init?: RequestInit,
): Promise<T> {
	// `new Headers` rather than a spread: a caller may pass a Headers instance or
	// an entry array, neither of which survives object spread. The generated calls
	// set their own Content-Type, so adding one here would only override the
	// boundary fetch picks for FormData.
	let response: Response;
	try {
		response = await fetch(apiUrl(url), {
			...init,
			headers: new Headers(init?.headers),
		});
	} catch (error) {
		const e = error as Error & { cause?: unknown };
		const cause = e.cause as
			| (Error & { cause?: unknown; code?: string })
			| undefined;
		console.error(
			`[DIAG fetch-reject] node=${process.version} aborted=${String(init?.signal?.aborted)} url=${url} name=${e?.name} message=${e?.message}`,
			`\n[DIAG cause] name=${cause?.name} code=${cause?.code} message=${cause?.message}`,
			`\n[DIAG cause.cause] ${String(cause?.cause)}`,
			`\n[DIAG stack] ${e?.stack}`,
			`\n[DIAG cause stack] ${cause?.stack}`,
		);
		throw error;
	}

	const contentType = response.headers.get("content-type");
	// Orval types a success that is not JSON, such as a CSV, as a Blob, and reading it
	// as one keeps a large file out of a string.
	if (response.ok && contentType !== null && !contentType.includes("json")) {
		return (await response.blob()) as T;
	}

	const text = await response.text();
	let body: unknown = text || undefined;

	if (text && contentType?.includes("json")) {
		try {
			body = JSON.parse(text);
		} catch (error) {
			// An unparseable success body is the caller's problem; on a failure it is
			// a proxy's HTML error page, and ApiError carries more than a SyntaxError.
			if (response.ok) {
				throw error;
			}
		}
	}

	if (!response.ok) {
		throw new ApiError(response.status, body);
	}

	return body as T;
}

const ARRAY_SLICE = 8192;

function* jsonChunks(value: unknown): Generator<string> {
	if (Array.isArray(value)) {
		yield "[";
		for (let start = 0; start < value.length; start += ARRAY_SLICE) {
			const slice = value.slice(start, start + ARRAY_SLICE);
			if (slice.every((item) => typeof item !== "object")) {
				const text = JSON.stringify(slice);
				yield (start > 0 ? "," : "") + text.slice(1, -1);
			} else {
				for (const [index, item] of slice.entries()) {
					yield start + index > 0 ? "," : "";
					yield* jsonChunks(item);
				}
			}
		}
		yield "]";
		return;
	}
	if (typeof value === "object" && value !== null) {
		yield "{";
		let first = true;
		for (const [key, item] of Object.entries(value)) {
			if (item === undefined) {
				continue;
			}
			yield `${first ? "" : ","}${JSON.stringify(key)}:`;
			first = false;
			yield* jsonChunks(item);
		}
		yield "}";
		return;
	}
	yield JSON.stringify(value);
}

// Orval's `override.formData` mutator for `edit_components`. The `series` part is a
// Blob of many small chunks, so a draft near its cap never exists as one JSON string
// and the browser can stream it; `batch` stays a string.
export function customEditComponentsFormData(body: {
	batch: unknown;
	series?: unknown;
}): FormData {
	const formData = new FormData();
	formData.append("batch", JSON.stringify(body.batch));
	if (body.series !== undefined) {
		formData.append(
			"series",
			new Blob(Array.from(jsonChunks(body.series)), {
				type: "application/json",
			}),
		);
	}
	return formData;
}
