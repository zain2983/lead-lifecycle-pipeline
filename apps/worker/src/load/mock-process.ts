// The mock contract servers as their own process. Prints their URLs as one JSON line, then serves until
// SIGTERM. `node --import tsx src/load/mock-process.ts <seed>`
import { startMockPlatforms } from "./mock-platforms.ts";

const mock = await startMockPlatforms({ seed: Number(process.argv[2] ?? 1) });
console.log(JSON.stringify({ urls: mock.urls }));
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void mock.close().then(() => process.exit(0));
  });
}
