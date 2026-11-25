import { useLingui } from "@lingui/react/macro";
import type { SolveOption } from "@tz-ps-conductor/sdk/generated/model";
import { UNSET_OPTION_VALUE } from "@/features/runs/constants";
import { ItemsSelect } from "@/features/runs/items-select";
import { useOptionValueLabel } from "@/features/runs/use-option-value-label";
import { type ChoiceValue, controlOf } from "@/features/runs/utils";
import { shownNumber } from "@/lib/format-number";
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
	const { t, i18n } = useLingui();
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
						? [{ value: UNSET_OPTION_VALUE, label: t`Default` }, ...allowed]
						: allowed
				}
				className={className}
				onChange={onValueChange}
				{...control}
			/>
		);
	}
	const defaultText =
		option.default == null
			? undefined
			: typeof option.default === "number"
				? shownNumber(i18n, option.default)
				: String(option.default);
	return (
		<Input
			inputMode={kind === "number" ? "decimal" : "text"}
			placeholder={
				defaultText === undefined ? undefined : t`default ${defaultText}`
			}
			value={String(value)}
			className={className}
			onChange={(event) => onValueChange(event.target.value)}
			{...control}
		/>
	);
}
