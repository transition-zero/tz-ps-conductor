import { useLingui } from "@lingui/react/macro";

/** The one sentence this app writes about a failed import; the server writes the rest. */
export function useImportFailureWords() {
	const { t } = useLingui();
	return t`The import failed.`;
}
