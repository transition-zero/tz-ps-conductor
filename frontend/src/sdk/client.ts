const BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "";

export class ApiError extends Error {
	constructor(
		readonly status: number,
		readonly body: unknown,
	) {
		super(`Request failed with status ${status}`);
		this.name = "ApiError";
	}
}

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

	const text = await response.text();
	let body: unknown = text || undefined;

	if (text && response.headers.get("content-type")?.includes("json")) {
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
