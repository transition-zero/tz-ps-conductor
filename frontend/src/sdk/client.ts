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
	const response = await fetch(`${BASE_URL}${url}`, {
		...init,
		headers: { "Content-Type": "application/json", ...init?.headers },
	});

	const text = await response.text();
	const body = text ? JSON.parse(text) : undefined;

	if (!response.ok) {
		throw new ApiError(response.status, body);
	}

	return body as T;
}
