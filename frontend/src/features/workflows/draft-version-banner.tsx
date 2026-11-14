import { Alert, AlertDescription, AlertTitle } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";

const CHANGED = "This workflow changed since your draft began.";
const CHOOSE =
	"Keeping your draft saves it over the newer version. Discarding it shows the newer version.";

/** A draft outlives a reload, so another client can save a version while it waits in the
 * browser. The modeller chooses; the editor makes neither choice for them. */
export function DraftVersionBanner({
	draftVersionId,
	currentVersionId,
	onKeep,
	onDiscard,
}: {
	draftVersionId: string | undefined;
	currentVersionId: string | undefined;
	onKeep: () => void;
	onDiscard: () => void;
}) {
	if (
		draftVersionId === undefined ||
		currentVersionId === undefined ||
		draftVersionId === currentVersionId
	) {
		return null;
	}
	return (
		<Alert variant="destructive">
			<AlertTitle>{CHANGED}</AlertTitle>
			<AlertDescription>
				{CHOOSE}
				<div className="flex gap-2 pt-2">
					<Button variant="outline" size="sm" onClick={onKeep}>
						Keep my draft
					</Button>
					<Button variant="outline" size="sm" onClick={onDiscard}>
						Discard my draft
					</Button>
				</div>
			</AlertDescription>
		</Alert>
	);
}
