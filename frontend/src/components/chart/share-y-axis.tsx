import { useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { useChartStore } from "@/components/chart/store";
import { Label } from "@/ui/label";
import { Switch } from "@/ui/switch";

export function ChartShareYAxis() {
	const { t } = useLingui();
	const id = useId();
	const shareY = useChartStore((state) => state.shareY);
	const setShareY = useChartStore((state) => state.setShareY);
	return (
		<div className="flex shrink-0 items-center gap-2">
			<Switch id={id} checked={shareY} onCheckedChange={setShareY} />
			<Label htmlFor={id} className="cursor-pointer font-normal">
				{t`Share y-axis`}
			</Label>
		</div>
	);
}
