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
	const response = await fetch(`${BASE_URL}${url}`, {
		...init,
		headers: new Headers(init?.headers),
	});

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
