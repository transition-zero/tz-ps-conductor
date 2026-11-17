import { useProjectLabel } from "@/features/projects/use-project-label";

export function ProjectName({ name }: { name: string }) {
	return useProjectLabel()(name);
}
