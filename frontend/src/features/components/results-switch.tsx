import { useLingui } from "@lingui/react/macro";
import { useId } from "react";
import { Label } from "@/ui/label";
import { Switch } from "@/ui/switch";

export interface ResultsSwitchProps {
	shown: boolean;
	disabled: boolean;
	onChange: (shown: boolean) => void;
}

export function ResultsSwitch({
	shown,
	disabled,
	onChange,
}: ResultsSwitchProps) {
	const { t } = useLingui();
	const id = useId();
	return (
		<div className="flex shrink-0 items-center gap-2" title={t`Results`}>
			<Switch
				id={id}
				checked={shown}
				disabled={disabled}
				onCheckedChange={onChange}
			/>
			<Label
				htmlFor={id}
				className="cursor-pointer font-normal @max-xl/toolbar:sr-only"
			>
				{t`Results`}
			</Label>
		</div>
	);
}
