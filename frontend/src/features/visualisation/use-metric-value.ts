import { useQuery } from "@tanstack/react-query";
import type { Network } from "@tz-ps-conductor/sdk/generated/model";
import { metricQuery } from "@/features/visualisation/cards";
import type { MetricCard } from "@/features/visualisation/model";
import { usePageFilter } from "@/features/visualisation/use-page-filter";
import {
	pageConditions,
	valuesQueryOptions,
} from "@/features/visualisation/values-query";

/** The query for a metric's figure, under the page filter. */
export function useMetricValue(
	network: Network,
	card: MetricCard,
	enabled = true,
) {
	const { conditions, window: pageWindow } = usePageFilter();
	const reduced =
		pageWindow &&
		card.source.kind === "formula" &&
		card.source.aggregate !== "count"
			? { offset: pageWindow.offset, limit: pageWindow.length }
			: undefined;
	const number = metricQuery(card, { time: reduced });
	const body = number && { ...number, ...pageConditions(conditions) };
	return useQuery({
		...valuesQueryOptions(network.project, network.name, network, body ?? {}),
		enabled: enabled && body !== undefined,
	});
}
