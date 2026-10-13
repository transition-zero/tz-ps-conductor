import { CopyIcon } from "@phosphor-icons/react";
import { toast } from "sonner";
import { Button } from "#/ui/components/button";

export function CopyButton({
	text,
	failure,
	className,
}: {
	text: string;
	failure: string;
	className?: string;
}) {
	return (
		<Button
			variant="secondary"
			size="xs"
			className={className}
			onClick={() =>
				navigator.clipboard.writeText(text).then(
					() => toast.success("Copied."),
					() => toast.error(failure),
				)
			}
		>
			<CopyIcon data-icon="inline-start" />
			Copy
		</Button>
	);
}
