import { useLingui } from "@lingui/react/macro";
import { type ComponentProps, useState } from "react";
import { takeOverDraft } from "@/features/drafts/draft-lock";
import { Button } from "@/ui/button";

export function TakeOverButton({
	project,
	name,
	...props
}: {
	project: string;
	name: string;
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
				void takeOverDraft(project, name).finally(() => setTaking(false));
			}}
		>
			{t`Take over`}
		</Button>
	);
}
