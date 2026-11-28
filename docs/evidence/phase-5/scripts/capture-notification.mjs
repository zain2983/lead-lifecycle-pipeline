import fs from "node:fs";
import http from "node:http";

http
  .createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      const h = { ...req.headers };
      if (h["x-sim-approval-secret"])
        h["x-sim-approval-secret"] =
          h["x-sim-approval-secret"] === process.env.SIM_APPROVAL_SECRET
            ? "<matches>"
            : `<DIFFERENT len ${h["x-sim-approval-secret"].length}>`;
      fs.appendFileSync(
        process.argv[2],
        `${JSON.stringify({ method: req.method, url: req.url, headers: h, body: b })}\n`,
      );
      res.writeHead(200, { "content-type": "application/json" }).end('{"ok":true}');
    });
  })
  .listen(3100, "0.0.0.0");
