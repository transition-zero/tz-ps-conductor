import { useLingui } from "@lingui/react/macro";
import { useNewNetwork } from "@/features/networks/use-new-network";
import { Button } from "@/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/ui/dropdown-menu";
import { ChevronDownIcon, CopyIcon, FileUpIcon, PlusIcon } from "@/ui/icons";

export function NewNetworkButton({
	project,
	canCopy = true,
	size = "default",
}: {
	project?: string;
	canCopy?: boolean;
	size?: "default" | "lg";
}) {
	const { t } = useLingui();
	const open = useNewNetwork((state) => state.open);
	return (
		<span className="inline-flex shrink-0 items-stretch">
			<Button
				size={size}
				onClick={() =>
					open(
						!canCopy && useNewNetwork.getState().tab === "copy"
							? "blank"
							: undefined,
						project,
					)
				}
				className="rounded-e-none bg-clip-border"
			>
				<PlusIcon />
				{t`New network`}
			</Button>
			<DropdownMenu>
				<DropdownMenuTrigger
					render={
						<Button
							size={size === "lg" ? "icon-lg" : "icon"}
							aria-label={t`More ways to create a network`}
							className="w-8 rounded-s-none border-s-primary-foreground/25 bg-clip-border"
						/>
					}
				>
					<ChevronDownIcon />
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-70">
					<DropdownMenuItem onClick={() => open("import", project)}>
						<FileUpIcon />
						{t`Import a network…`}
					</DropdownMenuItem>
					<DropdownMenuItem onClick={() => open("blank", project)}>
						<PlusIcon />
						{t`Blank network`}
					</DropdownMenuItem>
					{canCopy && (
						<DropdownMenuItem onClick={() => open("copy", project)}>
							<CopyIcon />
							{t`Copy a network…`}
						</DropdownMenuItem>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
		</span>
	);
}
