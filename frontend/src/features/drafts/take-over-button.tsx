import { useLingui } from "@lingui/react/macro";
import { type ComponentProps, useState } from "react";
import { type TakeOverFrom, takeOver } from "@/features/drafts/take-over";
import { Button } from "@/ui/button";

export function TakeOverButton({
	project,
	name,
	from,
	...props
}: {
	project: string;
	name: string;
	from?: TakeOverFrom;
} & Omit<ComponentProps<typeof Button>, "onClick" | "children">) {
	const { t } = useLingui();
	const [taking, setTaking] = useState(false);
	return (
		<Button
			variant="outline"
			{...props}
			disabled={taking || props.disabled}
			onClick={() => {
				setTaking(true);
				void takeOver(project, name, from).finally(() => setTaking(false));
			}}
		>
			{t`Take over`}
		</Button>
	);
}
