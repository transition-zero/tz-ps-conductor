import { createFileRoute, redirect } from "@tanstack/react-router";
import {
	readSeriesSetSearch,
	type SeriesSetSearch,
} from "#/features/series/series-set";

export const Route = createFileRoute(
	"/_shell/projects/$project/networks/$name/components/$type_/series/$attribute",
)({
	validateSearch: (search): Pick<SeriesSetSearch, "version"> => {
		const { version } = readSeriesSetSearch(search);
		return version === undefined ? {} : { version };
	},
	beforeLoad: ({ params, search }) => {
		throw redirect({
			to: "/projects/$project/networks/$name/components/$type/series",
			params: { project: params.project, name: params.name, type: params.type },
			search: { attribute: params.attribute, ...search },
			replace: true,
		});
	},
});
