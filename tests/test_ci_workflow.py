"""The hosted CI workflow (`.github/workflows/ci.yml`): its rules, each with a mutated copy that must break it."""

from __future__ import annotations

import re

import pytest
import yaml
from harness import REPO_ROOT

WORKFLOW = REPO_ROOT / ".github" / "workflows" / "ci.yml"
USES = re.compile(r"^\s*(?:-\s*)?uses:\s*(\S+?)(?:\s+#\s*(.*))?\s*$")
PINNED = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+@[0-9a-f]{40}$")


def workflow_problems(text: str) -> list[str]:
    """Every rule of the workflow that `text` breaks. An empty list means it keeps them all."""
    document = yaml.safe_load(text)
    problems: list[str] = []
    # YAML 1.1 reads the key `on` as the boolean True.
    triggers = document.get("on", document.get(True))
    if not isinstance(triggers, dict) or set(triggers) != {"push", "pull_request", "workflow_dispatch"}:
        problems.append("triggers are not exactly push, pull_request and workflow_dispatch")
    else:
        for name in ("push", "pull_request"):
            if (triggers[name] or {}).get("branches") != ["main"]:
                problems.append(f"{name} is not limited to the main branch")
    if "pull_request_target" in text:
        problems.append("pull_request_target is used")
    if document.get("permissions") != {"contents": "read"}:
        problems.append("the top-level permissions are not exactly contents: read")
    jobs = document.get("jobs") or {}
    if set(jobs) != {"gate"}:
        problems.append("the jobs are not exactly gate")
    for name, job in jobs.items():
        if "permissions" in job and job["permissions"] != {"contents": "read"}:
            problems.append(f"job {name} widens the permissions")
    job = jobs.get("gate") or {}
    if job.get("runs-on") != "windows-latest":
        problems.append("the runner is not windows-latest")
    if job.get("timeout-minutes") != 30:
        problems.append("the job has no 30 minute timeout")
    if (document.get("concurrency") or {}).get("cancel-in-progress") is not True:
        problems.append("concurrency does not cancel runs in progress")
    for line in text.splitlines():
        found = USES.match(line)
        if not found:
            continue
        reference, comment = found.groups()
        if not PINNED.match(reference):
            problems.append(f"{reference} is not pinned to a 40-hex commit")
        if not comment or not re.match(r"v\d", comment):
            problems.append(f"{reference} has no version comment")
    steps = job.get("steps") or []
    uses = {str(step["uses"]).split("@")[0]: step for step in steps if "uses" in step}
    if (uses.get("actions/checkout", {}).get("with") or {}).get("persist-credentials") is not False:
        problems.append("checkout does not set persist-credentials: false")
    if (uses.get("actions/checkout", {}).get("with") or {}).get("fetch-depth") != 0:
        problems.append("checkout does not fetch the full history")
    if str((uses.get("actions/setup-python", {}).get("with") or {}).get("python-version")) != "3.13":
        problems.append("Python is not 3.13")
    if str((uses.get("actions/setup-node", {}).get("with") or {}).get("node-version")) != "24":
        problems.append("Node is not 24")
    if "secrets." in text:
        problems.append("a secrets reference appears")
    commands = [str(step.get("run", "")) for step in steps]
    if not any("-r requirements-dev.txt" in command for command in commands):
        problems.append("the install does not use requirements-dev.txt")
    gates = [index for index, command in enumerate(commands) if "full_gate.ps1" in command]
    if len(gates) != 1 or gates[0] != len(commands) - 1:
        problems.append("the gate is not run exactly once, as the last step")
    elif "--with-host" in commands[gates[0]]:
        problems.append("the gate runs with --with-host")
    else:
        excluded = [index for index, command in enumerate(commands) if ".git/info/exclude" in command]
        installs = [index for index, command in enumerate(commands) if "venv" in command and "pip install" in command]
        if not excluded or ".venv/" not in commands[excluded[0]] or "__pycache__/" not in commands[excluded[0]]:
            problems.append("the environment is not excluded from the secret scan")
        elif not installs or excluded[0] > installs[0]:
            problems.append("the exclusion does not come before the environment is created")
    return problems


def move_exclusion_after_the_install(text: str) -> str:
    """The same workflow with the exclusion step moved to just before the gate step."""
    start = text.index("      - name: Keep the environment out of the secret scan\n")
    end = text.index("      - name: Set up Python\n")
    block = text[start:end]
    without = text[:start] + text[end:]
    gate = without.index("      - name: Run the gate\n")
    return without[:gate] + block + without[gate:]


def test_the_workflow_keeps_every_rule():
    assert workflow_problems(WORKFLOW.read_text(encoding="utf-8")) == []


@pytest.mark.parametrize(
    "mutate, message",
    [
        (lambda t: t.replace("  pull_request:\n", "  pull_request_target:\n"), "pull_request_target"),
        (lambda t: t.replace("  workflow_dispatch:\n", ""), "triggers are not exactly"),
        (
            lambda t: t.replace(
                "    branches:\n      - main\n  pull_request", "    branches:\n      - master\n  pull_request"
            ),
            "push is not limited",
        ),
        (
            lambda t: t.replace("permissions:\n  contents: read", "permissions:\n  contents: write", 1),
            "top-level permissions",
        ),
        (
            lambda t: t.replace(
                "    timeout-minutes: 30\n", "    timeout-minutes: 30\n    permissions:\n      contents: write\n"
            ),
            "widens the permissions",
        ),
        (lambda t: t.replace("@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09", "@v5"), "not pinned"),
        (lambda t: t.replace(" # v6.3.0", ""), "no version comment"),
        (lambda t: t.replace("          fetch-depth: 0\n", ""), "full history"),
        (lambda t: t.replace("persist-credentials: false", "persist-credentials: true"), "persist-credentials"),
        (lambda t: t.replace("run: powershell", "run: echo ${{ secrets.TOKEN }} && powershell"), "secrets"),
        (lambda t: t.replace("windows-latest", "ubuntu-latest"), "runner"),
        (lambda t: t.replace('python-version: "3.13"', 'python-version: "3.12"'), "Python"),
        (lambda t: t.replace('node-version: "24"', 'node-version: "22"'), "Node"),
        (lambda t: t.replace("-r requirements-dev.txt", "torch numpy"), "requirements-dev.txt"),
        (lambda t: t.replace("full_gate.ps1", "full_gate.ps1 --with-host"), "--with-host"),
        (
            lambda t: t.replace('Add-Content -LiteralPath .git/info/exclude -Value ".venv/"\n          ', ""),
            "excluded from the secret scan",
        ),
        (
            lambda t: t.replace('          Add-Content -LiteralPath .git/info/exclude -Value "__pycache__/"\n', ""),
            "excluded from the secret scan",
        ),
        (lambda t: move_exclusion_after_the_install(t), "does not come before the environment is created"),
        (lambda t: t.replace("cancel-in-progress: true", "cancel-in-progress: false"), "concurrency"),
        (lambda t: t.replace("timeout-minutes: 30", "timeout-minutes: 300"), "timeout"),
    ],
)
def test_each_rule_has_a_mutated_copy_that_breaks_it(mutate, message):
    text = WORKFLOW.read_text(encoding="utf-8").replace("\r\n", "\n")
    mutated = mutate(text)
    assert mutated != text, "the mutation changed nothing"
    problems = workflow_problems(mutated)
    assert any(message in problem for problem in problems), problems


def test_the_other_workflow_is_not_touched_by_the_triggers_of_this_one():
    # publish.yml runs only for pyproject.toml on main; a push that changes nothing else must not start it.
    publish = yaml.safe_load((REPO_ROOT / ".github" / "workflows" / "publish.yml").read_text(encoding="utf-8"))
    assert (publish.get("on") or publish.get(True))["push"]["paths"] == ["pyproject.toml"]
