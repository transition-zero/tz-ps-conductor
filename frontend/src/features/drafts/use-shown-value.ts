import { useLingui } from "@lingui/react/macro";
import { shownOrEmpty } from "@/features/drafts/utils";

export function useShownValue(): (value: unknown) => string {
	const { i18n } = useLingui();
	return (value) => shownOrEmpty(i18n, value);
}
