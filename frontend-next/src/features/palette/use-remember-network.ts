import { useEffect } from "react";
import { rememberNetwork } from "@/features/palette/recent-networks";

export function useRememberNetwork(project: string, name: string) {
	useEffect(() => rememberNetwork({ project, name }), [project, name]);
}
