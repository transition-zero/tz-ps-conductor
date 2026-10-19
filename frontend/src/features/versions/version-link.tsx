import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import type { VersionRef } from "./version-body";

export function VersionLink({
	version,
	className = "text-link",
	children,
	...rest
}: {
	version: VersionRef;
	className?: string;
	"aria-label"?: string;
	children: ReactNode;
}) {
	return (
		<Link
			to="/projects/$project/networks/$name/versions/$version"
			params={{
				project: version.project,
				name: version.network,
				version: version.version,
			}}
			className={className}
			{...rest}
		>
			{children}
		</Link>
	);
}
