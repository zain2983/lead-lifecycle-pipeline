import { SiteHeader } from "../../components/site-header.tsx";
import { SCENARIOS } from "../../lib/sites/scenarios.ts";

const CLICK = "?gclid=synthetic-scenario-gclid&fbclid=SyntheticScenarioFbclid";

export default function Scenarios() {
  return (
    <>
      <SiteHeader />
      <main className="case">
        <h1>Broken installs</h1>
        <p>
          Each way a click ID gets lost between the ad and the record, as a broken page and a fixed
          one. The links carry synthetic click IDs.
        </p>
        <ul>
          {Object.entries(SCENARIOS).map(([name, scenario]) => {
            const href = (mode: string) =>
              name === "redirect" ? `/go/${mode}${CLICK}` : `/scenarios/${name}/${mode}${CLICK}`;
            return (
              <li key={name}>
                {scenario.title}: <a href={href("broken")}>broken</a>,{" "}
                <a href={href("fixed")}>fixed</a>
              </li>
            );
          })}
        </ul>
      </main>
    </>
  );
}
