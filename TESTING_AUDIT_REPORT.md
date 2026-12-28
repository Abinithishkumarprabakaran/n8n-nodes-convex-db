# Testing and audit report: n8n-nodes-convex-db 0.1.0

Date: 2026-12-28

## Executive summary

**Recommendation: READY FOR PRODUCTION**

- The audit found 12 defects in the node: 3 high, 5 medium, 4 low. All are fixed and have regression tests.
- The most serious one sent the token of one user with the request of a different user.
- After the fixes, all 119 unit and integration tests pass, and all 35 end-to-end tests pass on each of four n8n versions.
- The node also ran correctly against a real local Convex backend.
- All results are from the final run with Vitest 5.1.2, except the manual run on the real Convex backend and the performance figures. The node code did not change after those.
- The first [CI run on GitHub](https://github.com/Abinithishkumarprabakaran/n8n-nodes-convex-db/actions/runs/52337162209) passed all five jobs.
- No critical or high defect is open in the shipped package. The items in [Remaining work](#remaining-work) are optional.

## Test results

| Category | Total | Passed | Failed | Skipped or blocked |
|---|---|---|---|---|
| Helpers: conversion, parsing, error text, slow patterns (`test/helpers.test.ts`) | 41 | 41 | 0 | 0 |
| `execute()` over local HTTP (`test/node.test.ts`) | 68 | 68 | 0 | 0 |
| Credential (`test/credentials.test.ts`) | 6 | 6 | 0 | 0 |
| Package and node description (`test/package.test.mjs`) | 4 | 4 | 0 | 0 |
| End to end, n8n 1.123.27 | 35 | 35 | 0 | 0 |
| End to end, n8n 2.50.20 | 35 | 35 | 0 | 0 |
| End to end, n8n 3.5.6 | 35 | 35 | 0 | 0 |
| End to end, n8n 3.7.6 | 35 | 35 | 0 | 0 |
| Real Convex backend, n8n 3.7.6 (manual run) | 17 steps | 17 | 0 | 0 |

The end-to-end tests install the packed tarball in an n8n container without internet access. They cover all operations, HTTP 400 to 503, connection reset, DNS failure, 150,000 results, 20 concurrent executions, the credential test, and an AI Agent that uses the node as a tool.

**Proof that the tests find the defects:** on the original code, 54 of the 119 tests failed. The first end-to-end suite had 33 tests, and 8 failed on the original code.

### Other checks

| Check | Result |
|---|---|
| ESLint (n8n strict cloud rules) | Passed, 1 false warning: it does not see a deploy key as a secret |
| TypeScript, source and tests | Passed |
| Clean `npm ci`, types, lint, build, and tests on Linux, Node 24 | Passed. Lint fails if the project is directly below `/`, for example `/app`. This is a limit of the n8n lint plugin. |
| Unit tests on Node 22 | Passed |
| Circular imports (madge) and dead code (knip) | None. knip lists `prettier`, `release-it`, and the e2e driver, which other tools start. |
| Workflow syntax (actionlint) | Passed |
| [CI on GitHub](https://github.com/Abinithishkumarprabakaran/n8n-nodes-convex-db/actions/runs/52337162209), commit `67c2ba7` | Passed: Node 22 and 24, and end to end on n8n 1, 2, and latest |
| Package contents and secret scan | 16 files, 59 kB, no secrets |

### Not executed or not applicable

| Item | Status |
|---|---|
| Publish workflow (`publish.yml`) | Not executed. Only the syntax was checked. It runs for the first time at the first release. |
| Convex Cloud | Not executed, because the audit used no production service |
| TLS certificate errors | Not executed. The node does not turn off certificate checks. |
| The 5-minute n8n timeout | Not executed. The value comes from the n8n source code. |
| Editor UI by hand, n8n queue mode | Not executed |
| Binary data, SQL, shell commands, file paths, templates | Not applicable. The node does not use them. |

## Defects

Reproduction steps are in the named tests. "e2e" is `test/e2e/driver.mjs`.

| # | Severity | Defect and effect | Fix | Test |
|---|---|---|---|---|
| 1 | High | **Wrong user token.** With expressions in the credential, each item used its own URL but the token of the first item. Requests ran as the wrong user, and a token could go to a different host. | The node gives n8n the credential of the current item | e2e: uses the token and the URL of the same item |
| 2 | High | **Wrong data written.** An expression without a result was sent as `0`, `false`, or `""`, so a mutation could overwrite good data. | The item fails and nothing is sent | e2e: does not write a default |
| 3 | High | **n8n stops responding.** One long line in a Convex error blocked the process: 2.9 s for 60,000 characters, 30 s for 200,000. | A pattern that does not backtrack. The e2e case with 200,000 characters takes 64 to 201 ms. | e2e: a hostile error message |
| 4 | Medium | **Large results failed** with "Maximum call stack size exceeded", for example 150,000 documents. | Items are added one at a time | e2e: returns 150,000 results |
| 5 | Medium | **Wrong argument types.** `"5"` from an expression was sent as text for a Number argument, and Convex rejects that. | Conversion to the selected type | e2e: converts expression results |
| 6 | Medium | **Arguments sent to a redirect target**, which can be a different host. n8n already removed the token. | Redirects are not followed, and the error explains why | e2e: does not follow redirects |
| 7 | Medium | **Invalid limit gave no results and no error**, for example `abc` or `0`. | A clear error | e2e: rejects a limit |
| 8 | Medium | **A full HTML page as the error message**, for example with a wrong URL. | A short message and a hint for the HTTP status | e2e: an HTML, empty, or malformed response |
| 9 | Low | An empty token was sent as `Bearer undefined` or `Bearer`. | An error before the request | `credentials.test.ts` |
| 10 | Low | An expression in the operation could change the request path. Only a workflow author can do this. | Only the supported operations are accepted | `node.test.ts`: only sends supported operations |
| 11 | Low | Unclear errors for an empty function name or a URL without `https://`. Repeated argument names lost a value without an error. | Clear errors | `node.test.ts`, `helpers.test.ts` |
| 12 | Low | Pagination did not stop if cursors repeated in a cycle. | The node remembers used cursors | `node.test.ts`: stops when cursors repeat |

The package also contained a 116 kB build cache file. It is now excluded.

### Changes in behavior

Version 0.1.0 is not on npm, so no existing workflow is affected. Items now fail, where they continued before, if an argument has no value or the wrong type, an argument name is empty or repeated, the limit is invalid, or the deployment URL redirects.

## Security

| Area | Result |
|---|---|
| Deploy key in execution data | Not found in 5 success and error cases on each n8n version |
| Deploy key sent to the AI model | Not found |
| Prototype pollution | Not possible with `__proto__` or `constructor` in arguments and responses |
| SSRF | The URL comes only from the credential. n8n has its own SSRF protection, which the operator turns on. |
| Shipped dependencies | None. `npm audit --omit=dev` reports 0 vulnerabilities. |
| Development dependencies | 22 advisories (0 critical, 2 high, 20 moderate), down from 34 (2 critical). They come from the n8n build tool, and are not in the package. |
| License | MIT, with no shipped dependencies |

**Risks that remain by design**

- A person with access to the credential can use it in the HTTP Request node and send the key to any host. The audit confirmed this. **Allowed HTTP Request Domains: None** stops it and does not affect this node. The README now explains this.
- `http://` URLs are accepted, because self-hosted deployments can need them. The README now has a warning.

## Coverage

| Statements | Branches | Functions | Lines |
|---|---|---|---|
| 100% | 97.43% | 100% | 100% |

`npm run test:coverage` fails below 90%.

## Performance

Measured on Windows 11 with Node 24 and a local server, so network latency is almost zero.

| Case | Time | Requests | Longest event loop block | Heap growth |
|---|---|---|---|---|
| 1,000 items | 0.24 s | 1,000 | 5 ms | 9 MB |
| 10,000 items | 2.0 s | 10,000 | 7 ms | 27 MB |
| 100,000 documents, paginated | 0.32 s | 1,000 | 14 ms | 33 MB |
| 15 MB response | 0.09 s | 1 | 52 ms | 60 MB |
| 15 MB arguments | 0.14 s | 1 | 66 ms | 75 MB |
| 50 executions of 100 items at once | 1.2 s | 5,000 | 23 ms | 45 MB |

No memory leak: after 3,000 executions, the heap was 0.16 MB larger than at the start.

**Bottleneck:** the node sends one request at a time, and pages have 100 documents. With 50 ms of latency, 1,000 items take about 50 s. This keeps the order of writes. For many writes, send one list to one mutation.

## CI changes

- `ci.yml` now also runs the type check, the dependency audit, the coverage limit, Node 22 and 24, and the end-to-end tests on n8n 1, 2, and latest. It has read-only permissions.
- `publish.yml` now runs the tests before a release. Before, a release could go out with failed tests.

## Remaining work

1. **Consider a Timeout option.** n8n stops a request after 5 minutes, but the Convex action continues. The audit confirmed that an action continues after a disconnect. A retry then runs it two times.
2. **Consider more detail with "Continue on error".** The output has only the message. For example, it does not have the name of the field that Convex rejected.
3. **Pin GitHub Actions to commit hashes** for stronger supply-chain protection. They now use version tags.
