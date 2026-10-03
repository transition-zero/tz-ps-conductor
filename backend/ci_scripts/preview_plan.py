"""Plan a PR's Cloud Run preview from its event and the repository variables, as ``key=value``.

    python ci_scripts/preview_plan.py --event labeled --pr 354 --sha "$SHA" \\
        --project "$GCP_PROJECT_ID" --region "$GCP_REGION" \\
        --workload-identity-provider "$GCP_WORKLOAD_IDENTITY_PROVIDER" \\
        --service-account "$GCP_SERVICE_ACCOUNT" \\
        --access-domain "$PREVIEW_ACCESS_DOMAIN"

An empty variable leaves the preview unconfigured, and ``missing`` names each one. The IAP
service agent is named from the project number in the provider's resource name.
"""

from __future__ import annotations

import argparse
import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass

REPOSITORY = "tz-ps-composer"
RUNTIME_ACCOUNT_NAME = "tz-ps-composer-preview"

_ACTIONS = {
    "labeled": "deploy",
    "synchronize": "deploy",
    "ready_for_review": "deploy",
    "unlabeled": "teardown",
    "closed": "teardown",
}
_VARIABLES = {
    "project": "GCP_PROJECT_ID",
    "region": "GCP_REGION",
    "workload_identity_provider": "GCP_WORKLOAD_IDENTITY_PROVIDER",
    "service_account": "GCP_SERVICE_ACCOUNT",
    "access_domain": "PREVIEW_ACCESS_DOMAIN",
}
_PR = re.compile(r"[1-9]\d*")
_SHA = re.compile(r"[0-9a-f]{40}")
_PROVIDER = re.compile(
    r"projects/(\d+)/locations/global/workloadIdentityPools/[^/]+/providers/[^/]+"
)


@dataclass(frozen=True)
class PreviewPlan:
    action: str
    configured: bool
    missing: list[str]
    service: str
    repository: str
    package: str
    image: str
    pr_tag: str
    sha_tag: str
    version: str
    runtime_service_account: str
    iap_service_agent: str
    access_member: str


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--event", required=True, choices=sorted(_ACTIONS))
    parser.add_argument("--pr", required=True, type=_matching(_PR, "a positive integer"))
    parser.add_argument("--sha", required=True, type=_matching(_SHA, "a full lowercase commit id"))
    for option in _VARIABLES:
        parser.add_argument(f"--{option.replace('_', '-')}", default="")
    args = parser.parse_args(argv)
    provider = args.workload_identity_provider
    if provider and not _PROVIDER.fullmatch(provider):
        parser.error(
            f"GCP_WORKLOAD_IDENTITY_PROVIDER {provider!r} is not projects/PROJECT_NUMBER/"
            "locations/global/workloadIdentityPools/POOL/providers/PROVIDER"
        )
    plan = build_preview_plan(
        event=args.event,
        pr=args.pr,
        sha=args.sha,
        variables={option: getattr(args, option) for option in _VARIABLES},
    )
    for key, value in vars(plan).items():
        print(f"{key}={_render(value)}")
    return 0


def build_preview_plan(*, event: str, pr: str, sha: str, variables: dict[str, str]) -> PreviewPlan:
    missing = [_VARIABLES[option] for option, value in variables.items() if not value]
    project, region = variables["project"], variables["region"]
    name = f"tz-ps-composer-pr-{pr}"
    configured = not missing
    provider = _PROVIDER.fullmatch(variables["workload_identity_provider"])
    return PreviewPlan(
        action=_ACTIONS[event],
        configured=configured,
        missing=missing,
        service=name,
        repository=REPOSITORY,
        package=name,
        image=f"{region}-docker.pkg.dev/{project}/{REPOSITORY}/{name}" if configured else "",
        pr_tag=f"pr-{pr}",
        sha_tag=sha,
        version=f"0.0.0+pr{pr}.{sha[:7]}",
        runtime_service_account=(
            f"{RUNTIME_ACCOUNT_NAME}@{project}.iam.gserviceaccount.com" if configured else ""
        ),
        iap_service_agent=(
            f"service-{provider[1]}@gcp-sa-iap.iam.gserviceaccount.com"
            if configured and provider
            else ""
        ),
        access_member=f"domain:{variables['access_domain']}" if configured else "",
    )


def _matching(pattern: re.Pattern[str], meaning: str) -> Callable[[str], str]:
    def parse(value: str) -> str:
        if not pattern.fullmatch(value):
            raise argparse.ArgumentTypeError(f"{value!r} is not {meaning}")
        return value

    return parse


def _render(value: object) -> str:
    if isinstance(value, bool):
        return str(value).lower()
    if isinstance(value, list):
        return " ".join(value)
    return str(value)


if __name__ == "__main__":
    raise SystemExit(main())
