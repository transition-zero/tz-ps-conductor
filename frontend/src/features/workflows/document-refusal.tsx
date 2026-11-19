import type { WorkflowRefusal } from "@tz-ps-conductor/sdk/generated/model/workflowRefusal";
import { Alert, AlertDescription } from "#/ui/components/alert";

const PLACES: Record<string, string> = {
	variables: "Variables",
	steps: "Steps",
	name: "Name",
};

/** A refusal that names a step belongs to that node's panel; every other one belongs
 * here, beside Save, because no node holds it and a save would answer 422. */
export function DocumentRefusal({
	refusal,
}: {
	refusal: WorkflowRefusal | undefined;
}) {
	if (refusal === undefined || refusal.step_id !== null) {
		return null;
	}
	return (
		<Alert variant="destructive">
			<AlertDescription>
				{readPlace(refusal.location)}: {refusal.message}
			</AlertDescription>
		</Alert>
	);
}

/** The part of the document a location names, as a modeller reads it: `variables.0` is
 * the first row of the Variables panel. */
function readPlace(location: string): string {
	const [head, next] = location.split(".");
	const place = PLACES[head ?? ""] ?? location;
	const row = Number(next);
	return Number.isInteger(row) ? `${place}, row ${row + 1}` : place;
}
