#!/usr/bin/env python3
"""Runs sim/tests/lead-triage.test.js on the LOCAL Sim instance and prints the report.

Sim v0.9.66 can list and run workflow tests over HTTP, but only its chat agent can create one. So this
registers the file in the local instance's own database: it uploads it with the CLI, marks that file as a test
body and adds the workflow_test row. Local synthetic instance only.

Needs: Sim up with WORKFLOW_TESTS=true; the sim CLI environment of sim/README.md section 3 (SIM_ENDPOINT,
SIM_API_KEY, SIM_WORKSPACE); SIM_LOCAL_USER_EMAIL and SIM_LOCAL_USER_PASSWORD (infra/sim/.env), because the
run endpoint takes a signed-in session. Usage: python3 sim/tests/run-local.py [deployed|draft]
"""

import hashlib
import http.cookiejar
import json
import os
import subprocess
import sys
import time
import urllib.request
import uuid
from pathlib import Path

BASE = "http://localhost:3000"
NAME = "lead-triage"
HERE = Path(__file__).resolve().parent
SOURCE = HERE / f"{NAME}.test.js"


def sql(statement, **values):
    args = ["docker", "exec", "-i", "llp-sim-db-1", "sh", "-c",
            'psql -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB" "$@"', "psql"]
    for key, value in values.items():
        args += ["-v", f"{key}={value}"]
    return subprocess.run(args, input=statement, text=True, capture_output=True, check=True).stdout.strip()


def register(workspace):
    source_hash = hashlib.sha256(SOURCE.read_bytes()).hexdigest()
    current = sql("select source_hash from workflow_test where workspace_id = :'w' and name = :'n' "
                  "and deleted_at is null", w=workspace, n=NAME)
    if current == source_hash:
        return
    upload = subprocess.run(
        ["pnpm", "exec", "sim", "files", "upload", str(SOURCE), "--name", f"{NAME}-{source_hash[:8]}.test.js"],
        cwd=HERE.parent.parent, text=True, capture_output=True, check=True).stdout
    data = json.loads(upload[upload.index("{"):])
    file_id = data.get("data", data)["id"]
    sql("""begin;
update workflow_test set deleted_at = now() where workspace_id = :'w' and name = :'n' and deleted_at is null;
update workspace_files set context = 'test' where id = :'f' and workspace_id = :'w';
insert into workflow_test (id, workspace_id, name, title, body_file_id, source_hash, created_by_user_id)
select :'id', :'w', :'n', 'lead-triage safety (preview)', id, :'h', user_id from workspace_files where id = :'f';
commit;""", w=workspace, n=NAME, f=file_id, h=source_hash, id=str(uuid.uuid4()))


def main():
    version = sys.argv[1] if len(sys.argv) > 1 else "deployed"
    workspace = os.environ["SIM_WORKSPACE"]
    register(workspace)
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def call(path, body=None):
        request = urllib.request.Request(
            BASE + path, data=None if body is None else json.dumps(body).encode(),
            headers={"Content-Type": "application/json", "Origin": BASE})
        with opener.open(request, timeout=120) as response:
            return json.load(response)

    call("/api/auth/sign-in/email", {"email": os.environ["SIM_LOCAL_USER_EMAIL"],
                                     "password": os.environ["SIM_LOCAL_USER_PASSWORD"]})
    started = call(f"/api/workspaces/{workspace}/tests/run", {"version": version, "names": [NAME]})
    run_id = started["runs"][0]["runId"]
    for _ in range(300):
        run = call(f"/api/workspaces/{workspace}/tests/{NAME}/runs/{run_id}")["run"]
        if run["status"] != "running":
            break
        time.sleep(2)
    summary = {k: run[k] for k in ("id", "status", "version", "passed", "failed", "skipped", "error")}
    summary["ranAgainst"] = [{k: r[k] for k in ("name", "version", "draft")} for r in run["ranAgainst"]]
    summary["tests"] = [
        {"name": " > ".join(t["path"]), "status": t["status"], "checks": [c["status"] for c in t["checks"]],
         "error": (t.get("error") or {}).get("message"),
         "executionIds": [e["executionId"] for e in t["executions"]]}
        for t in (run.get("report") or {}).get("tests", [])
    ]
    print(json.dumps(summary, indent=2))
    sys.exit(0 if run["status"] == "passed" else 1)


if __name__ == "__main__":
    main()
