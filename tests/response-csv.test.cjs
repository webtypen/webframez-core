const assert = require("node:assert/strict");
const test = require("node:test");
const { Response } = require("../dist");

test("sendCsv preserves empty rows, whitespace and default formatting", async () => {
    const response = new Response({ mode: "aws-lambda" });
    const result = await response.sendCsv([[""], [" "], ["a", "b"], [], ["c", "d"], [""]]);

    assert.equal(result, response);
    assert.equal(response.content, "\uFEFF\n \na;b\n\nc;d\n");
    assert.equal(response.headers["Content-Type"], "text/csv");
    assert.equal(response.headers["Content-Disposition"], "attachment;filename=export.csv");
});

test("sendCsv supports custom separators and preformatted or empty content", async () => {
    const response = new Response({ mode: "aws-lambda" });
    const options = { seperator: ",", eol: "\r\n", skipUtf8BOM: true };
    await response.sendCsv([["a", "b"], ["c", "d"]], "table.csv", options);
    assert.equal(response.content, "a,b\r\nc,d");

    await response.sendCsv("a;b\nc;d", "table.csv", options);
    assert.equal(response.content, "a;b\nc;d");

    await response.sendCsv([]);
    assert.equal(response.content, "\uFEFF");
});
