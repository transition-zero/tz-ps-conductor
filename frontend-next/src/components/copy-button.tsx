import { useLingui } from "@lingui/react/macro";
import { writeClipboard } from "@/components/data-grid/clipboard";
import { Button } from "@/ui/button";
import { CopyIcon } from "@/ui/icons";
import { toast } from "@/ui/toast";

/** Puts `text` on the clipboard, and says in a toast whether it went. */
export function CopyButton({ text }: { text: string }) {
	const { t } = useLingui();
	return (
		<Button
			type="button"
			variant="outline"
			size="xs"
			onClick={() => {
				void writeClipboard(text).then((written) =>
					toast.add({
						title: written ? t`Copied.` : t`Could not copy the text.`,
						type: written ? "success" : "error",
					}),
				);
			}}
		>
			<CopyIcon data-icon="inline-start" strokeWidth={1.75} />
			{t`Copy`}
		</Button>
	);
}
