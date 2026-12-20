import { SiteHeader } from "../../components/site-header.tsx";
import { DestinationsNote } from "../destinations-note.tsx";
import type { Status } from "./load.ts";

const minute = (value: Date) => `${value.toISOString().slice(0, 16).replace("T", " ")} UTC`;

function Reconciliation({ run }: { run: Status["reconciliation"] }) {
  if (!run) return <p>No run is stored yet.</p>;
  return (
    <>
      <p data-gap={run.unexplainedGap ?? "unknown"}>
        <strong>Unexplained gap: {run.unexplainedGap ?? "unknown"}</strong>. Latest run:{" "}
        {run.status}, click dates {run.clickDateFrom} to {run.clickDateTo} ({run.timeZone}),
        counting rules {run.ruleVersion},{" "}
        {run.completedAt
          ? `finished ${minute(run.completedAt)}`
          : `started ${minute(run.startedAt)}`}
        .
      </p>
      {run.released.length > 0 && (
        <div className="scroll">
          <table>
            <caption>Conversions: released for sending?</caption>
            <thead>
              <tr>
                <th>Platform</th>
                <th>Released</th>
                <th>Withheld by a rule</th>
                <th>Lost or pending</th>
              </tr>
            </thead>
            <tbody>
              {run.released.map((row) => (
                <tr key={row.destination}>
                  <th scope="row">{row.destination}</th>
                  <td>{row.passed}</td>
                  <td>{row.excluded}</td>
                  <td>{row.lost}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

/** Four figures at a glance; the sections below give each one's detail. */
function Tiles({ status }: { status: Status }) {
  const gap = status.reconciliation?.unexplainedGap;
  const sum = (pick: (q: NonNullable<Status["queues"]>[number]) => number) =>
    status.queues === null ? "unknown" : status.queues.reduce((n, q) => n + pick(q), 0);
  const dead = sum((q) => q.deadLettered);
  return (
    <div className="tiles">
      <div className={`tile ${gap === 0 ? "good" : "watch"}`}>
        <span>Unexplained gap</span>
        <b>{gap ?? "unknown"}</b>
      </div>
      <div className="tile">
        <span>Latest reconciliation</span>
        <b>{status.reconciliation?.status ?? "none yet"}</b>
      </div>
      <div className="tile">
        <span>Jobs waiting</span>
        <b>{sum((q) => q.waiting)}</b>
      </div>
      <div className={`tile ${dead === 0 ? "good" : "watch"}`}>
        <span>Dead-lettered</span>
        <b>{dead}</b>
      </div>
    </div>
  );
}

export function StatusView({ status }: { status: Status | null }) {
  return (
    <>
      <SiteHeader current="/status" />
      <main className="case wide">
        <h1>Pipeline status</h1>
        <p>
          Counts only: no lead text, names, contact details or record IDs. All data is synthetic:
          test level, synthetic clicks, no ad spend, a simulated customer.
        </p>
        <DestinationsNote />
        {status === null ? (
          <p role="alert">
            The database could not be read, so the state of the pipeline is unknown.
          </p>
        ) : (
          <>
            {status.simulated && (
              <p role="note">
                This database holds simulated traffic. Platform answers for it came from in-process
                fakes, not from any ad platform.
              </p>
            )}
            <p>
              Read {minute(status.generatedAt)}; refreshed at most every 30 seconds. “Today” is{" "}
              {status.today} (UTC); “7 days” is {status.weekFrom} to today.
            </p>

            <Tiles status={status} />

            <h2>Last reconciliation</h2>
            <Reconciliation run={status.reconciliation} />

            <h2>Counts by stage and outcome</h2>
            <div className="stage-grid">
              {status.stages.map((stage) => (
                <div className="scroll" key={stage.stage}>
                  <table data-stage={stage.stage}>
                    <caption>
                      {stage.stage} <small>(by the time {stage.dated})</small>
                    </caption>
                    <thead>
                      <tr>
                        <th>Outcome</th>
                        <th>Today</th>
                        <th>7 days</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stage.outcomes.length === 0 ? (
                        <tr>
                          <th scope="row">none recorded</th>
                          <td>0</td>
                          <td>0</td>
                        </tr>
                      ) : (
                        stage.outcomes.map((row) => (
                          <tr key={row.outcome} data-outcome={row.outcome}>
                            <th scope="row">{row.outcome}</th>
                            <td>{row.today}</td>
                            <td>{row.week}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>

            <h2>Queue depth now</h2>
            {status.queues === null ? (
              <p role="alert">The queue tables could not be read: depth unknown.</p>
            ) : (
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Queue</th>
                      <th>Waiting</th>
                      <th>Running</th>
                      <th>Dead-lettered</th>
                    </tr>
                  </thead>
                  <tbody>
                    {status.queues.map((queue) => (
                      <tr key={queue.queue}>
                        <th scope="row">{queue.queue}</th>
                        <td>{queue.waiting}</td>
                        <td>{queue.active}</td>
                        <td>{queue.deadLettered}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </main>
    </>
  );
}
