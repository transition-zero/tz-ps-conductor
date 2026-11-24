import { ArrowCircleUpIcon } from "@phosphor-icons/react";
import { useQuery } from "@tanstack/react-query";
import { getGetVersionQueryOptions } from "@tz-ps-conductor/sdk/generated/capabilities/capabilities";
import { useState } from "react";
import { CopyButton } from "#/features/runs/copy-button";
import { Alert, AlertDescription, AlertTitle } from "#/ui/components/alert";
import { Button } from "#/ui/components/button";
import { isInDesktopApp } from "./desktop-bridge";
import { upgradeCommand } from "./upgrade-command";

const DISMISSED_KEY = "update-banner:dismissed";

function readDismissed(): string | null {
	try {
		return localStorage.getItem(DISMISSED_KEY);
	} catch {
		return null;
	}
}

function writeDismissed(version: string) {
	try {
		localStorage.setItem(DISMISSED_KEY, version);
	} catch {
		// Dismissed for this visit only.
	}
}

export function UpdateBanner() {
	const { data } = useQuery(getGetVersionQueryOptions());
	const [dismissed, setDismissed] = useState(readDismissed);
	const newer = data?.newer_release;

	if (!data || !newer || isInDesktopApp() || dismissed === newer.version) {
		return null;
	}

	const command = upgradeCommand(newer);
	return (
		<Alert role="status" aria-label="Update available" className="shrink-0">
			<ArrowCircleUpIcon />
			<AlertTitle>Conductor {newer.version} is available</AlertTitle>
			<AlertDescription>
				<p>
					This is {data.version}.{" "}
					<a
						className="text-link"
						href={newer.url}
						target="_blank"
						rel="noreferrer"
					>
						Read the release notes
					</a>
					. To upgrade a wheel install, run:
				</p>
				<pre className="mt-1 overflow-x-auto rounded-md bg-muted px-2 py-1.5 font-mono text-foreground text-xs">
					{command}
				</pre>
				<div className="mt-2 flex gap-2">
					<CopyButton text={command} failure="Could not copy the command." />
					<Button
						variant="ghost"
						size="xs"
						onClick={() => {
							writeDismissed(newer.version);
							setDismissed(newer.version);
						}}
					>
						Dismiss
					</Button>
				</div>
			</AlertDescription>
		</Alert>
	);
}
