import type { ReactNode } from "react";
import type { Capability } from "#/sdk/generated/model/capability";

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
