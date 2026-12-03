import { useLingui } from "@lingui/react/macro";
import type { TextCard } from "@tz-ps-conductor/sdk/generated/model";
import { useId } from "react";
import {
	CustomiseHeader,
	CustomiseTitle,
} from "@/features/visualisation/customise";
import { Heading, Text } from "@/ui/icons";
import { Input } from "@/ui/input";
import { Label } from "@/ui/label";
import { ScrollArea } from "@/ui/scroll-area";
import { Textarea } from "@/ui/textarea";

const HEADING_LENGTH = 80;
const NOTE_LENGTH = 280;

export function TextSettings({
	card,
	readOnly,
	onHide,
	onChange,
}: {
	card: TextCard;
	readOnly: boolean;
	onHide: () => void;
	onChange: (card: TextCard) => void;
}) {
	const { t, i18n } = useLingui();
	const id = useId();
	const used = i18n.number(card.note.length);
	const most = i18n.number(NOTE_LENGTH);
	const label =
		"flex items-center gap-1.5 [&_svg]:size-3.5 [&_svg]:text-muted-foreground";
	return (
		<>
			<CustomiseHeader onHide={onHide}>
				<CustomiseTitle>{t`Text`}</CustomiseTitle>
			</CustomiseHeader>
			<ScrollArea className="min-h-0 flex-1">
				<div className="flex flex-col gap-3.5 p-4">
					<div className="flex flex-col gap-1.5">
						<Label htmlFor={`${id}-heading`} className={label}>
							<Heading />
							{t`Heading`}
						</Label>
						<Input
							id={`${id}-heading`}
							autoComplete="off"
							required
							maxLength={HEADING_LENGTH}
							disabled={readOnly}
							value={card.heading}
							onChange={(event) =>
								onChange({ ...card, heading: event.target.value })
							}
						/>
					</div>
					<div className="flex flex-col gap-1.5">
						<Label htmlFor={`${id}-note`} className={label}>
							<Text />
							{t`Note`}
							<span
								id={`${id}-count`}
								className="ms-auto font-normal text-muted-foreground text-xs tabular-nums"
							>
								{t`${used} of ${most}`}
							</span>
						</Label>
						<Textarea
							id={`${id}-note`}
							rows={4}
							maxLength={NOTE_LENGTH}
							aria-describedby={`${id}-count ${id}-help`}
							disabled={readOnly}
							value={card.note}
							onChange={(event) =>
								onChange({ ...card, note: event.target.value })
							}
						/>
						<p id={`${id}-help`} className="text-muted-foreground text-xs">
							{t`Plain text. Leave it empty for a heading on its own.`}
						</p>
					</div>
				</div>
			</ScrollArea>
		</>
	);
}
