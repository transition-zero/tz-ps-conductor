import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

export function useRelativeTime() {
	const { t, i18n } = useLingui();
	return (iso: string) => {
		const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60_000);
		if (minutes < 1) return t`just now`;
		if (minutes < 60)
			return t`${plural(minutes, { one: "# minute ago", other: "# minutes ago" })}`;
		const hours = Math.floor(minutes / 60);
		if (hours < 24)
			return t`${plural(hours, { one: "# hour ago", other: "# hours ago" })}`;
		const days = Math.floor(hours / 24);
		if (days < 30)
			return t`${plural(days, { one: "# day ago", other: "# days ago" })}`;
		return i18n.date(iso, { dateStyle: "medium" });
	};
}
