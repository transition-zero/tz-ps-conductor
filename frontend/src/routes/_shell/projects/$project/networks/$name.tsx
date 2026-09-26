import { createFileRoute } from "@tanstack/react-router";
import {
	PageHeader,
	PageHeaderHeading,
	PageHeaderTitle,
} from "#/ui/components/page-header";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name",
)({
	component: NetworkPage,
});

function NetworkPage() {
	const { name } = Route.useParams();

	return (
		<div className="flex min-h-0 flex-1 flex-col gap-5 p-5">
			<PageHeader>
				<PageHeaderHeading>
					<PageHeaderTitle>{name}</PageHeaderTitle>
				</PageHeaderHeading>
			</PageHeader>
		</div>
	);
}
