import { Link } from "@tanstack/react-router";
import { Alert, AlertDescription, AlertTitle } from "#/ui/components/alert";

const OF_ANOTHER_VERSION = "This run is of another version of the workflow.";
const WHY_NO_STATUSES =
	"An edit during a run makes a new version, and the run carries on with its own. So the nodes here show no status.";

export function RunVersionBanner({
	runId,
	runVersionId,
	currentVersionId,
}: {
	runId: string;
	// Null while the version of either side is unknown, which keeps the banner silent.
	runVersionId?: string;
	currentVersionId?: string;
}) {
	if (
		runVersionId === undefined ||
		currentVersionId === undefined ||
		runVersionId === currentVersionId
	) {
		return null;
	}
	return (
		<Alert>
			<AlertTitle>{OF_ANOTHER_VERSION}</AlertTitle>
			<AlertDescription>
				{WHY_NO_STATUSES}{" "}
				<Link
					to="/workflow-runs/$id"
					params={{ id: runId }}
					className="text-link"
				>
					Open the run
				</Link>
			</AlertDescription>
		</Alert>
	);
}
