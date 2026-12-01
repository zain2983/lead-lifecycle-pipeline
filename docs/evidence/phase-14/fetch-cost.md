# pg-boss fetch time against backlog

`node --import tsx src/load/fetch-cost.ts` (in `apps/worker`): one fetch from `conversion-google`
(`key_strict_fifo`, pg-boss 12.40.0) in a throwaway schema, one connection, 40 fetches per size, on the
local Postgres 17 container. Each job has its own key. Run once, on an otherwise idle database.

| Jobs waiting | Fetches timed | Median ms | p95 ms |
| ------------ | ------------- | --------- | ------ |
| 100          | 40            | 1.2       | 1.5    |
| 1000         | 40            | 1.7       | 1.9    |
| 5000         | 40            | 4.5       | 5.6    |
| 10000        | 40            | 7.3       | 7.5    |
| 30000        | 40            | 21.5      | 22.8   |
| 60000        | 40            | 234.2     | 348.8  |
