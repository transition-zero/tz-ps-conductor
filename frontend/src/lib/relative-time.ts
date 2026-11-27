import { useLingui } from "@lingui/react/macro";

export function useRelativeTime() {
	const { t, i18n } = useLingui();
	return (iso: string) => {
		const elapsed = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
		if (elapsed < 1) return t`just now`;
		const minutes = i18n.number(elapsed);
		if (elapsed < 60) return t`${minutes}m ago`;
		const hours = i18n.number(Math.floor(elapsed / 60));
		if (elapsed < 24 * 60) return t`${hours}h ago`;
		const days = i18n.number(Math.floor(elapsed / (24 * 60)));
		if (elapsed < 30 * 24 * 60) return t`${days}d ago`;
		return i18n.date(iso, { dateStyle: "medium" });
	};
}
