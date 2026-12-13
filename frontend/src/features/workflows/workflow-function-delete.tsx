import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { getRouteApi } from "@tanstack/react-router";
import { useState } from "react";
import { listCalls, removeFunction } from "@/features/workflows/functions";
import { useWorkflowEditing } from "@/features/workflows/use-workflow-editing";
import {
	unfoldPath,
	useFoldScope,
} from "@/features/workflows/use-workflow-folds";
import { Button } from "@/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverDescription,
	PopoverHeader,
	PopoverTitle,
	PopoverTrigger,
} from "@/ui/popover";

const routeApi = getRouteApi("/_shell/projects/$project/workflows/$workflow");

/** Delete function: at once when no call uses it, else a guard that shows the calls. */
export function WorkflowFunctionDelete({ name }: { name: string }) {
	const { t } = useLingui();
	const { form, edit } = useWorkflowEditing();
	const navigate = routeApi.useNavigate();
	const scope = useFoldScope();
	const [open, setOpen] = useState(false);
	const calls = form === null ? [] : listCalls(form, name);
	const remove = () => {
		let isRemoved = false;
		edit((current) => {
			const removed = removeFunction(current, name);
			if ("blockedBy" in removed) return current;
			isRemoved = true;
			return removed.form;
		});
		if (isRemoved)
			void navigate({
				search: (prev) => ({ ...prev, function: undefined }),
				replace: true,
			});
	};
	const showCalls = () => {
		setOpen(false);
		if (form === null) return;
		for (const call of calls) unfoldPath(scope, form, call);
		const [first] = calls;
		void navigate({
			search: (prev) => ({ ...prev, step: first, function: undefined }),
			replace: true,
		});
	};
	return (
		<Popover
			open={open}
			onOpenChange={(next) => setOpen(next && calls.length > 0)}
		>
			<PopoverTrigger
				render={
					<Button
						variant="outline"
						className="w-fit text-destructive"
						onClick={() => {
							if (calls.length === 0) remove();
						}}
					/>
				}
			>
				{t`Delete function`}
			</PopoverTrigger>
			<PopoverContent align="start" className="w-80 gap-3 p-4">
				<PopoverHeader>
					<PopoverTitle>{t`${name} is still called`}</PopoverTitle>
					<PopoverDescription>
						{plural(calls.length, {
							one: "Remove its # call step, then delete the function.",
							other: "Remove its # call steps, then delete the function.",
						})}
					</PopoverDescription>
				</PopoverHeader>
				<Button
					variant="outline"
					className="w-fit self-end"
					onClick={showCalls}
				>
					{t`Show the calls`}
				</Button>
			</PopoverContent>
		</Popover>
	);
}
