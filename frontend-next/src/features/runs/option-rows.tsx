import { useLingui } from "@lingui/react/macro";
import { ItemsSelect } from "@/features/runs/items-select";
import type { RawRow } from "@/features/runs/utils";
import { Button } from "@/ui/button";
import { XIcon } from "@/ui/icons";
import { Input } from "@/ui/input";

export function OptionRows({
	keys,
	value,
	onValueChange,
	disabled,
	errorId,
}: {
	keys: string[];
	value: RawRow[];
	onValueChange: (rows: RawRow[]) => void;
	disabled: boolean;
	errorId: string | undefined;
}) {
	const { t, i18n } = useLingui();
	const edit = (id: string, change: Partial<RawRow>) =>
		onValueChange(
			value.map((row) => (row.id === id ? { ...row, ...change } : row)),
		);

	return (
		<div className="flex flex-col gap-1">
			{value.map((row, index) => {
				const number = i18n.number(index + 1);
				const name = row.key.trim();
				const nameAtFault =
					errorId !== undefined &&
					(name === ""
						? row.value.trim() !== ""
						: value.some(
								(other) => other.id !== row.id && other.key.trim() === name,
							));
				const valueAtFault =
					errorId !== undefined && name !== "" && row.value.trim() === "";
				return (
					<div key={row.id} className="flex items-center gap-1">
						{keys.length > 0 ? (
							<ItemsSelect
								aria-label={t`Option name ${number}`}
								aria-invalid={nameAtFault}
								aria-describedby={nameAtFault ? errorId : undefined}
								value={row.key}
								items={keys.map((key) => ({ value: key, label: key }))}
								placeholder={t`Name`}
								disabled={disabled}
								className="min-w-0 flex-1"
								onChange={(key) => edit(row.id, { key })}
							/>
						) : (
							<Input
								aria-label={t`Option name ${number}`}
								aria-invalid={nameAtFault}
								aria-describedby={nameAtFault ? errorId : undefined}
								placeholder={t`Name`}
								className="min-w-0 flex-1"
								value={row.key}
								disabled={disabled}
								onChange={(event) => edit(row.id, { key: event.target.value })}
							/>
						)}
						<Input
							aria-label={t`Option value ${number}`}
							aria-invalid={valueAtFault}
							aria-describedby={valueAtFault ? errorId : undefined}
							placeholder={t`Value`}
							className="w-25 shrink-0"
							value={row.value}
							disabled={disabled}
							onChange={(event) => edit(row.id, { value: event.target.value })}
						/>
						<Button
							type="button"
							variant="ghost"
							size="icon-xs"
							aria-label={t`Remove option ${number}`}
							disabled={disabled}
							onClick={() =>
								onValueChange(value.filter((each) => each.id !== row.id))
							}
						>
							<XIcon />
						</Button>
					</div>
				);
			})}
		</div>
	);
}
