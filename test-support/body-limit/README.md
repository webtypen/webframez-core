# Packed WebApplication body-limit check

This is an opt-in Node 24 HTTP benchmark. Run it from a built Core checkout with installed dependencies. Use a disposable directory inside the checkout so the unpacked module can resolve those dependencies. The regular unit suite does not allocate large request bodies.

```sh
set -eu
fixture=$(mktemp -d "$PWD/node_modules/body-limit-XXXXXXXX")
npm pack --offline --ignore-scripts --pack-destination "$fixture"
mkdir -p "$fixture/node_modules/@webtypen/webframez-core"
tar -xzf "$fixture"/*.tgz --strip-components=1 -C "$fixture/node_modules/@webtypen/webframez-core"
env -i PATH="$PATH" NODE_ENV=test node --max-old-space-size=352 test-support/body-limit/run.cjs "$fixture" --repeat > "$fixture/results.jsonl" 2> "$fixture/server.log"
```

Append `--apache` after `--repeat` on macOS to also run a temporary, unprivileged reverse proxy using the system Apache binaries. No system configuration or daemon is used. Each listener uses 127.0.0.1 and an ephemeral port. The harness cleans up the temporary upload and Apache files. Keep the tarball and logs for comparison. Intentional 413 and aborted requests produce error output in the server log.

## Cases and limits

- Each case boots a fresh WebApplication using the actual module extracted from the package. The default case omits the option. The boot case passes 64 MiB exclusively through the public boot option. Only the two consumer compatibility cases set a post-boot override, matching 64 MiB and the base64 expansion of 20 MiB plus 64 KiB, respectively.
- Valid JSON at each cap must return 200. One extra byte must return 413. The separate chunked case has no Content-Length. Closing an upload after a partial write must leave the handler untouched and the next request usable.
- The chat request carries three synthetic 8 MiB attachments encoded as base64. All 1, 4 or 8 connections submit an initial 1 KiB. Once all requests have reached the listener, the client releases the remaining bytes together. Upload time includes that synchronization. Batch duration measures the interval from release until all uploads complete.
- Each fresh child samples 40 serial health requests before the uploads. The driver starts another GET every 5 ms while uploads are outstanding, with up to four concurrent probes. Reported latencies are in milliseconds. Use the sample counts and max values alongside nearest-rank percentiles. `--repeat` runs each concurrency level three times. No application services, storage database or real chat data are used.
- Peak RSS comes from the child process high-water mark. The baseline is taken after boot and garbage collection. The child has a 640 MiB V8 old-space cap, 20 HTTP connections and a 15 s request timeout. The driver kills a child after 30 s or upon observing RSS above 1280 MiB via `ps` at 50 ms intervals. It also checks the high-water mark at exit. This is a sampled guard, so instantaneous spikes can exceed the threshold. Reserve memory for Node, native buffers and the load generator separately.
- Multipart is tested through Storage.upload and its local driver. A 64 MiB plus one byte file is expected to succeed and the file size is checked separately. The JSON parser cap does not cover this path. Use independent upload and storage quotas.
- The optional proxy case reports how plain LimitRequestBody behaves for a proxied request. The explicit test policy requires Content-Length, rejects a body larger than 32 MiB before forwarding it, and accepts the same payload at a 64 MiB limit. It rejects a lengthless request with 411. This fixture leaves the backend byte counter enabled and is not a production ingress configuration.

## Rollout

An increased global cap applies before route handling, including unrelated endpoints. Check the real ingress limit and concurrency budget independently. Keep the change separate if the measured RSS or health latency is too high. For a large import, start with one active upload per worker, enforce a route-specific limit at ingress, and keep the lower limit for other requests. Measure representative mixed traffic and near-cap bodies under the actual worker memory limit before widening admission.
