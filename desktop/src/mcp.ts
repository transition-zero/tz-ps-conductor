const CAPABILITIES_TIMEOUT_MS = 5_000;

interface CapabilitiesPage {
	readonly mcp_server?: { readonly is_available?: boolean };
}

/** Whether the backend at `origin` serves MCP now; `undefined` when it does not answer.
 * A save that waits for solves has already written `mcp.enabled`, so the document alone
 * does not say. */
export async function isMcpServed(
	origin: string,
): Promise<boolean | undefined> {
	try {
		const response = await fetch(`${origin}/api/capabilities`, {
			signal: AbortSignal.timeout(CAPABILITIES_TIMEOUT_MS),
		});
		if (!response.ok) {
			return undefined;
		}
		const page = (await response.json()) as CapabilitiesPage;
		return page.mcp_server?.is_available === true;
	} catch {
		return undefined;
	}
}
