import { ApiError } from "@tz-ps-conductor/sdk/client";
import { problemSlug } from "@/features/product-tips/problem-slug";
import { track } from "@/features/product-tips/track";
import { problemOf } from "@/lib/errors";

function reasonOf(error: unknown): string {
	return (
		problemSlug(problemOf(error)?.type) ??
		(error instanceof ApiError ? "refused" : "connection-dropped")
	);
}

/** A taken name sends nothing: the user is offered another. */
export function trackRefusedUpload(framework: string, error: unknown) {
	const reason = reasonOf(error);
	if (reason === "network-exists") return;
	track("network_imported", { framework, outcome: "failed", reason });
}
