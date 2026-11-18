import { useLingui } from "@lingui/react/macro";
import type { DialogRefusal } from "@/features/networks/utils";
import { Button } from "@/ui/button";

export function RefusalNotice({
	name,
	refusal,
	onReload,
	reloading = false,
}: {
	name: string;
	refusal: DialogRefusal;
	onReload?: () => void;
	reloading?: boolean;
}) {
	const { t } = useLingui();
	return (
		<p
			role="alert"
			className="flex flex-wrap items-center gap-x-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-destructive"
		>
			{refusal.stale
				? [t`${name} changed since you opened it.`, refusal.detail]
						.filter(Boolean)
						.join(" ")
				: refusal.detail}
			{refusal.stale && onReload !== undefined && (
				<Button
					variant="link"
					size="xs"
					className="px-0"
					disabled={reloading}
					onClick={onReload}
				>
					{t`Reload`}
				</Button>
			)}
		</p>
	);
}
