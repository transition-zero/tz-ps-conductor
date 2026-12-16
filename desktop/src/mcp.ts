const CAPABILITIES_TIMEOUT_MS = 5_000;

interface CapabilitiesPage {
	readonly mcp_server?: {
		readonly is_available?: boolean;
		readonly allows_deletes?: boolean;
	};
}

export interface ServedMcp {
	readonly isServed: boolean;
	readonly allowsDeletes: boolean;
}

/** What the backend at `origin` serves now; `undefined` when it does not answer.
 * A save that waits for solves has already written `mcp`, so the document alone does
 * not say. */
export async function readServedMcp(
	origin: string,
): Promise<ServedMcp | undefined> {
	try {
		const response = await fetch(`${origin}/api/capabilities`, {
			signal: AbortSignal.timeout(CAPABILITIES_TIMEOUT_MS),
		});
		if (!response.ok) {
			return undefined;
		}
		const page = (await response.json()) as CapabilitiesPage;
		return {
			isServed: page.mcp_server?.is_available === true,
			allowsDeletes: page.mcp_server?.allows_deletes === true,
		};
	} catch {
		return undefined;
	}
}
