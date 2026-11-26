import { useLingui } from "@lingui/react/macro";

export function useDuration() {
	const { t, i18n } = useLingui();
	return (seconds: number) => {
		const whole = Math.max(0, Math.round(seconds));
		const h = i18n.number(Math.floor(whole / 3600));
		const m = i18n.number(Math.floor((whole % 3600) / 60));
		const s = i18n.number(whole % 60);
		return whole >= 3600
			? t`${h}h ${m}m`
			: whole >= 60
				? t`${m}m ${s}s`
				: t`${s}s`;
	};
}
