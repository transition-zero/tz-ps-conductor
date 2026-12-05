import { useLingui } from "@lingui/react/macro";
import { useNavigate } from "@tanstack/react-router";
import type { Run } from "@tz-ps-conductor/sdk/generated/model";
import { useEffect, useRef } from "react";
import { useDuration } from "@/components/elapsed";
import { useFailureWords } from "@/features/runs/use-failure-words";
import {
	formatObjective,
	isInFlight,
	isPartlyConverged,
} from "@/features/runs/utils";

/** The desktop app's notification for a solve that ends while the window is unfocused,
 * so the toast and the tray, which say it already, are out of sight. */
export function useEndingNotices(runs: readonly Run[] | undefined) {
	const { t, i18n } = useLingui();
	const failureWords = useFailureWords();
	const duration = useDuration();
	const navigate = useNavigate();
	const seen = useRef(runs);

	useEffect(
		() =>
			window.desktop?.notifications?.onOpen(({ project, name, id }) => {
				void navigate({
					to: "/projects/$project/networks/$name/solve",
					params: { project, name },
					search: { run: id },
				});
			}),
		[navigate],
	);

	useEffect(() => {
		const before = seen.current;
		seen.current = runs;
		const bridge = window.desktop?.notifications;
		if (
			bridge === undefined ||
			before === undefined ||
			runs === undefined ||
			document.hasFocus()
		)
			return;
		for (const run of runs) {
			const { network } = run;
			if (
				!network ||
				run.status === "cancelled" ||
				isInFlight(run) ||
				!isInFlight(before.find((each) => each.id === run.id))
			)
				continue;
			const { name, project } = network;
			let notice: { title: string; body: string };
			if (run.status === "failed") {
				const { title, meaning } =
					failureWords[run.failure_reason ?? "unknown"];
				notice = {
					title: t`Couldn't solve ${name}`,
					body: t`${title}. ${meaning}`,
				};
			} else if (isPartlyConverged(run)) {
				notice = {
					title: t`Solved ${name}, partly converged`,
					body: t`Power flow did not converge everywhere. Check the warnings before you use the results.`,
				};
			} else {
				const began = Date.parse(run.started_at ?? run.submitted_at);
				const ended = run.finished_at
					? Date.parse(run.finished_at)
					: Date.now();
				const took = duration((ended - began) / 1000);
				const objective =
					run.objective == null
						? undefined
						: formatObjective(run.objective, i18n);
				notice = {
					title: t`Solved ${name}`,
					body:
						objective === undefined
							? t`Took ${took}`
							: t`Took ${took} · objective ${objective}`,
				};
			}
			void bridge.show({ ...notice, run: { project, name, id: run.id } });
		}
	}, [runs, t, i18n, failureWords, duration]);
}
