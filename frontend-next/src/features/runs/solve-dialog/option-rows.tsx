import { useLingui } from "@lingui/react/macro";
import { ItemsSelect } from "@/features/runs/solve-dialog/items-select";
import type { RawRow } from "@/features/runs/solve-dialog/solve-options";
import { Button } from "@/ui/button";
import { XIcon } from "@/ui/icons";
import { Input } from "@/ui/input";

export function OptionRows({
	keys,
	value,
	onValueChange,
	disabled,
}: {
	keys: string[];
	value: RawRow[];
	onValueChange: (rows: RawRow[]) => void;
	disabled: boolean;
}) {
	const { t } = useLingui();
	const edit = (id: string, change: Partial<RawRow>) =>
		onValueChange(
			value.map((row) => (row.id === id ? { ...row, ...change } : row)),
		);

	return (
		<div className="flex flex-col gap-1">
			{value.map((row, index) => {
				const number = index + 1;
				return (
					<div key={row.id} className="flex items-center gap-1">
						{keys.length > 0 ? (
							<ItemsSelect
								aria-label={t`Option name ${number}`}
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
								placeholder={t`Name`}
								className="min-w-0 flex-1"
								value={row.key}
								disabled={disabled}
								onChange={(event) => edit(row.id, { key: event.target.value })}
							/>
						)}
						<Input
							aria-label={t`Option value ${number}`}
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
