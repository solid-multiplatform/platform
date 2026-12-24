# Roku request service on a TV

| Field   | Value                                                                                                                                                                         |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Date    | 2026-12-24                                                                                                                                                                    |
| Targets | `roku`                                                                                                                                                                        |
| Device  | physical: TCL 50S435 Roku TV                                                                                                                                                  |
| OS      | Roku OS 16.1.4                                                                                                                                                                |
| Script  | `scripts/lab/lab.mjs` `roku build`, `roku install`, `roku launch`, `roku shot`, on an app made by `solid-platform init --targets roku` whose screen prints each request below |
| Result  | 7 requests, each as expected                                                                                                                                                  |
| Source  | This record (work unit services-u03)                                                                                                                                          |

Each request went through `request()` from `@solid-multiplatform/platform/network`, that is the Roku host's `request` service, `boundedFetch` over the firmware's `fetch`, built from this repository's packages. What the screen showed:

| Request                                            | Result                                                                                            |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| A public HTTPS page, with an `Accept` header       | 200, `ok`, `headers.get('Content-Type')` gave `text/html`, the body held the page                 |
| A server that answers after 5 s, `timeoutMs: 2000` | rejected with `TimeoutError` after 1989 ms                                                        |
| A server that answers after 3 s, aborted at 300 ms | rejected with `AbortError` 289 ms after the request began, by the TV's clock                      |
| A redirect to the public page                      | the firmware followed it: 200 and the page's body; the headers included the redirect's `Location` |
| `redirect: 'manual'`                               | rejected with `TypeError` before anything was sent                                                |
| A 404                                              | resolved, `ok` false                                                                              |
| A host that does not exist                         | rejected with `TypeError` (the firmware could not resolve the name)                               |

The run was repeated after the provider began sending a bare URL to the firmware's `fetch` as is (when the call sets no method, header or body), with the same results. The app waited 6 s after the last request: the late answers of the deadline and abort cases changed nothing on screen. The deadline case is also in `packages/platform/tests/roku-device/host-app.tsx`, checked by `run-host.mjs` beside its own abort case; that suite was not run for this record.

The raw output of this run (screenshots) is not in the repository.
