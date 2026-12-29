"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { writeFileSync, readFileSync } = require("node:fs");
const http = require("node:http");
const { join } = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

const host = "127.0.0.1";

async function withApache(directory, backend, health, test) {
    // Opt-in macOS fixture. Never load the host machine's Apache configuration.
    assert.equal(process.platform, "darwin");
    assert.ok(process.getuid() !== 0, "Use a non-privileged user");
    const reservation = http.createServer();
    reservation.listen(0, host);
    await once(reservation, "listening");
    const port = reservation.address().port;
    const config = join(directory, "httpd.conf");
    const errorLog = join(directory, "apache-error.log");
    writeFileSync(config, [
        'ServerRoot "' + directory + '"',
        'DefaultRuntimeDir "' + directory + '"',
        'PidFile "' + join(directory, "apache.pid") + '"',
        'ErrorLog "' + errorLog + '"',
        "ServerName 127.0.0.1",
        "Listen 127.0.0.1:" + port,
        "Timeout 10",
        ...["mpm_prefork", "unixd", "authz_core", "proxy", "proxy_http", "rewrite"].map(name =>
            "LoadModule " + name + "_module /usr/libexec/apache2/mod_" + name + ".so"),
        "User #" + process.getuid(),
        "Group #" + process.getgid(),
        "ProxyRequests Off",
        "ProxyPass /default/ http://127.0.0.1:" + backend + "/",
        "<Location /default/>",
        "    Require all granted",
        "    LimitRequestBody 33554432",
        "</Location>",
        "RewriteEngine On",
        "RewriteCond %{HTTP:Content-Length} !^[0-9]+$",
        "RewriteRule ^/cap-(32|64)/import$ - [R=411,L]",
        ...[32, 64].flatMap(size => [
            "RewriteCond %{HTTP:Content-Length} -gt" + size * 1024 * 1024,
            "RewriteRule ^/cap-" + size + "/import$ - [R=413,L]",
            "ProxyPass /cap-" + size + "/ http://127.0.0.1:" + backend + "/",
            "<Location /cap-" + size + "/>",
            "    Require all granted",
            "    LimitRequestBody " + size * 1024 * 1024,
            "</Location>",
        ]),
        "",
    ].join("\n"));
    await new Promise(resolve => reservation.close(resolve));

    const proxy = spawn("/usr/sbin/httpd", ["-X", "-f", config], { env: {}, stdio: ["ignore", "ignore", "inherit"] });
    const exit = once(proxy, "exit");
    const stop = setTimeout(() => proxy.kill("SIGKILL"), 20000);
    try {
        for (let i = 0; i < 50; i++) {
            if (proxy.exitCode !== null) throw new Error("Apache failed: " + proxy.exitCode);
            try {
                await health(port);
                return await test(port);
            } catch (error) {
                if (error.code !== "ECONNREFUSED") throw error;
                await delay(50);
            }
        }
        throw new Error("Apache did not become ready");
    } catch (error) {
        try { console.error(readFileSync(errorLog, "utf8")); } catch {}
        throw error;
    } finally {
        if (proxy.exitCode === null && !proxy.signalCode) proxy.kill("SIGTERM");
        await exit;
        clearTimeout(stop);
    }
}

module.exports = { withApache };
