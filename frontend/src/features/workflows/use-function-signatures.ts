import { useMemo } from "react";
import type { Signatures } from "@/features/workflows/scope";
import { useWorkflowProblemsContext } from "@/features/workflows/use-workflow-problems-context";

/** The signatures of the workflow's functions, by name, as the last check that passed gave them. */
export function useFunctionSignatures(): Signatures {
	const functions = useWorkflowProblemsContext()?.check.functions;
	return useMemo(
		() => new Map((functions ?? []).map((held) => [held.name, held])),
		[functions],
	);
}
