"""Local JSON-only commands; no model loading, training or rollout execution."""

import argparse
import sys

from .analysis import compare_policies, validate_workspace
from .fixtures import synthetic_workspace
from .models import Registry, ValidationError
from .planning import plan_tests
from .storage import Workspace, json_text, load_workspace, write_json_exclusive, write_workspace


def parser() -> argparse.ArgumentParser:
    result = argparse.ArgumentParser(
        prog="policy-verification",
        description="Validate policy evidence, describe paired outcomes, and plan additional tests. "
                    "Every report remains UNDECIDED; no statistical release procedure is implemented.",
    )
    subcommands = result.add_subparsers(dest="command", required=True)
    for name, help_text in (
        ("init", "Create a new empty JSON workspace (destination must not exist)"),
        ("demo", "Create a hand-authored synthetic fixture; never real evidence"),
        ("validate", "Check JSON schema, policy lineage, identity and cost ledger"),
        ("plan", "Plan additional paired tests under an incremental estimated budget; do not execute"),
        ("report", "Describe fixed-pool paired outcomes; decision always UNDECIDED"),
    ):
        command = subcommands.add_parser(name, help=help_text)
        command.add_argument("--workspace", required=True, help="Directory containing registry/evidence/costs/candidates")
        if name in ("plan", "report"):
            command.add_argument("--parent", required=True, help="Registered direct parent policy_id")
            command.add_argument("--child", required=True, help="Registered child policy_id")
            command.add_argument("--output", help="New JSON output file; existing files are never overwritten")
        if name == "plan":
            command.add_argument("--strategy", choices=("uniform", "drift", "risk-uncertainty"), required=True)
            command.add_argument("--budget", type=float, required=True, help="Additional estimated paired-test cost; finite and nonnegative")
            command.add_argument("--cost-unit", choices=("seconds", "env_steps", "inference_queries"), default="seconds")
    return result


def main(argv=None) -> int:
    args = parser().parse_args(argv)
    try:
        if args.command in ("init", "demo"):
            workspace = Workspace(Registry()) if args.command == "init" else synthetic_workspace()
            path = write_workspace(args.workspace, workspace)
            output = {"workspace": str(path.resolve()), **validate_workspace(workspace)}
            if args.command == "demo":
                output.update(evidence_kind="synthetic", decision="UNDECIDED",
                              notice="Synthetic fixture only; no real execution or policy verification occurred",
                              parent_policy_id="demo-parent", child_policy_id="demo-child")
        else:
            workspace = load_workspace(args.workspace)
            if args.command == "validate":
                output = validate_workspace(workspace)
            elif args.command == "report":
                output = compare_policies(workspace, args.parent, args.child)
            else:
                output = plan_tests(workspace, args.parent, args.child, args.strategy, args.budget, args.cost_unit)
            if getattr(args, "output", None):
                write_json_exclusive(args.output, output)
        sys.stdout.write(json_text(output))
        return 0
    except ValidationError as exc:
        sys.stderr.write(f"Validation error: {exc}\n")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
