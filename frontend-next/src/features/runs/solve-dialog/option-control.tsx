import { useLingui } from "@lingui/react/macro";
import type { SolveOption } from "@tz-ps-composer/sdk/generated/model";
import { ItemsSelect } from "@/features/runs/solve-dialog/items-select";
import {
	type ChoiceValue,
	controlOf,
	UNCHOSEN,
} from "@/features/runs/solve-dialog/solve-options";
import { useOptionValueLabel } from "@/features/runs/solve-dialog/use-option-value-label";
import { Input } from "@/ui/input";
import { Switch } from "@/ui/switch";

export function OptionControl({
	option,
	value,
	onValueChange,
	className,
	...control
}: {
	option: SolveOption;
	value: ChoiceValue;
	onValueChange: (value: string | boolean) => void;
	className?: string;
	id: string;
	disabled: boolean;
	onBlur: () => void;
	"aria-invalid": boolean;
	"aria-describedby": string | undefined;
}) {
	const { t } = useLingui();
	const valueLabel = useOptionValueLabel();
	const kind = controlOf(option);

	if (kind === "switch") {
		return (
			<Switch
				checked={value === true}
				onCheckedChange={onValueChange}
				{...control}
			/>
		);
	}
	if (kind === "select") {
		const allowed =
			option.value_type === "boolean"
				? [
						{ value: "true", label: t`On` },
						{ value: "false", label: t`Off` },
					]
				: (option.allowed_values ?? []).map((each) => ({
						value: each,
						label: valueLabel(each),
					}));
		return (
			<ItemsSelect
				value={String(value)}
				items={
					option.default == null
						? [{ value: UNCHOSEN, label: t`Default` }, ...allowed]
						: allowed
				}
				className={className}
				onChange={onValueChange}
				{...control}
			/>
		);
	}
	return (
		<Input
			inputMode={kind === "number" ? "decimal" : "text"}
			placeholder={t`Default`}
			value={String(value)}
			className={className}
			onChange={(event) => onValueChange(event.target.value)}
			{...control}
		/>
	);
}
