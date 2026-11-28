import { ApiError } from "@tz-ps-conductor/sdk/client";
import { track } from "@/features/product-tips/track";
import { problemOf } from "@/lib/errors";

const PROBLEMS = "/problems/";
const SLUG = /^[a-z0-9][a-z0-9-]*$/;

function reasonOf(error: unknown): string {
	const type = problemOf(error)?.type;
	const slug =
		typeof type === "string" && type.startsWith(PROBLEMS)
			? type.slice(PROBLEMS.length)
			: "";
	if (SLUG.test(slug)) return slug;
	return error instanceof ApiError ? "refused" : "connection-dropped";
}

/** Reports an upload the server or the connection refused. A taken name sends nothing,
 * as the caller asks for another name instead. */
export function trackRefusedUpload(framework: string, error: unknown) {
	const reason = reasonOf(error);
	if (reason === "network-exists") return;
	track("network_imported", { framework, outcome: "failed", reason });
}
