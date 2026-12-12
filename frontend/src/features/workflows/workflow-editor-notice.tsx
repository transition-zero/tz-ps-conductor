import type { ReactNode } from "react";

export function WorkflowEditorNotice({ children }: { children: ReactNode }) {
	return (
		<div className="flex flex-1 items-center justify-center bg-background p-6">
			<div className="flex max-w-xl min-w-0 flex-col items-center gap-2 rounded-xl border border-dashed bg-card px-12 py-10 text-center">
				{children}
			</div>
		</div>
	);
}
