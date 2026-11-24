import type { Capability } from "@tz-ps-conductor/sdk/generated/model/capability";
import type { ReactNode } from "react";

export function HistoryNote({
	history,
	children,
}: {
	history: Capability;
	children: ReactNode;
}) {
	return (
		<p className="text-muted-foreground text-sm">
			{children}
			{history.reason === "git-not-installed" && <> {history.detail}</>}
		</p>
	);
}
