import { useLingui } from "@lingui/react/macro";

/** A duration as the bar and the nodes show it: "48s", "2m 1s", "1h 4m". */
export function useElapsedWords() {
	const { t } = useLingui();
	return (milliseconds: number) => {
		const seconds = Math.max(0, Math.floor(milliseconds / 1000));
		const minutes = Math.floor(seconds / 60);
		const hours = Math.floor(minutes / 60);
		const second = seconds % 60;
		const minute = minutes % 60;
		if (hours > 0) return t`${hours}h ${minute}m`;
		if (minutes > 0) return t`${minutes}m ${second}s`;
		return t`${seconds}s`;
	};
}
