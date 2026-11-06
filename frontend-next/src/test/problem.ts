import { HttpResponse } from "msw";

export function problemResponse(
	status: number,
	slug: string,
	detail: string,
	extra: Record<string, unknown> = {},
) {
	return HttpResponse.json(
		{ type: `/problems/${slug}`, title: slug, status, detail, ...extra },
		{ status, headers: { "content-type": "application/problem+json" } },
	);
}
