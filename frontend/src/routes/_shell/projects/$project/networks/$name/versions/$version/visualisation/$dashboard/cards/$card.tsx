import { createFileRoute } from "@tanstack/react-router";
import { cardSearch } from "@/features/visualisation/dashboards";

// The dashboard's route draws the editor over its cards, so it keeps its scroll.
export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/versions/$version/visualisation/$dashboard/cards/$card",
)({
	validateSearch: cardSearch,
	component: () => null,
});
