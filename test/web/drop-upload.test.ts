import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { humanBytes, uploadRefusal } from "../../web/assets/logic.js";

/**
 * 🛑 THE PURE TESTS BELOW ALL PASS WITH THE DROP HANDLER UNWIRED, which is the
 * trap `agents-wiring.test.ts` records. So the wiring is asserted separately,
 * against the source text, with comments stripped first — prose must not be
 * able to satisfy a code check.
 */
const APP = readFileSync(
  new URL("../../web/assets/app.js", import.meta.url),
  "utf8",
);

const APP_CODE = APP.replace(/\/\*[\s\S]*?\*\//g, "")
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("//"))
  .join("\n");

/** One top-level function's body in `app.js`, comments already gone. */
function bodyOf(name: string): string {
  const m = new RegExp(
    `\\n(?:async )?function ${name}\\([\\s\\S]*?\\n\\}`,
  ).exec(APP_CODE);
  assert.notEqual(m, null, `${name}() not found in app.js`);

  return m![0];
}

const KB = 1024;
const MB = 1024 * 1024;

// ── humanBytes ───────────────────────────────────────────────────────────

test("humanBytes names the unit a person would read", () => {
  assert.equal(humanBytes(0), "0 bytes");
  assert.equal(humanBytes(1), "1 byte");
  assert.equal(humanBytes(512), "512 bytes");
  assert.equal(humanBytes(KB), "1 KB");
  assert.equal(humanBytes(10 * MB), "10 MB");
});

/**
 * ⚠️ A FRACTION IS KEPT TO ONE PLACE, because "10 MB is over the 10 MB limit"
 * is the sentence a whole-number rounding produces and it reads as a bug.
 */
test("humanBytes keeps one decimal place, so a refusal cannot quote two equal numbers", () => {
  assert.equal(humanBytes(1.5 * MB), "1.5 MB");
  assert.equal(humanBytes(10.5 * MB), "10.5 MB");
  // A trailing .0 is noise, so it is dropped.
  assert.equal(humanBytes(2 * MB), "2 MB");
  // ⚠️ AND ONE PLACE IS GENUINELY NOT ENOUGH TO SEPARATE A NEAR MISS. This is
  // the reason `uploadRefusal` falls back to exact bytes below.
  assert.equal(humanBytes(10 * MB + 1), "10 MB");
});

// ── uploadRefusal ────────────────────────────────────────────────────────

test("a file under the cap is not refused", () => {
  assert.equal(uploadRefusal({ name: "notes.txt", size: 10 }, 10 * MB), null);
});

/**
 * 🛑 THE BOUNDARY, IN BOTH DIRECTIONS. A `>=` here would refuse a file the
 * server accepts, and the two limits must agree exactly: `handleUpload`
 * refuses only when the total EXCEEDS the cap.
 */
test("🛑 a file EXACTLY at the cap is accepted, matching the server's own test", () => {
  assert.equal(
    uploadRefusal({ name: "big.bin", size: 10 * MB }, 10 * MB),
    null,
  );
});

test("🛑 a file over the cap is refused, and the message names the FILE and both sizes", () => {
  const why = uploadRefusal({ name: "video.mp4", size: 50 * MB }, 10 * MB);

  assert.notEqual(why, null);
  // Which file, so a multi-file drop says which one was dropped.
  assert.match(why as string, /video\.mp4/);
  assert.match(why as string, /50 MB/);
  assert.match(why as string, /10 MB/);
});

/**
 * 🛑 A NEAR MISS MUST NOT READ "10 MB — the limit is 10 MB". One decimal place
 * cannot separate 10.04 MB from the cap, and a refusal that quotes one number
 * twice reads as a bug rather than as a limit.
 */
test("🛑 a file JUST over the cap quotes exact bytes, never the same number twice", () => {
  const size = 10 * MB + 1024;
  const why = uploadRefusal({ name: "near.bin", size }, 10 * MB) as string;

  assert.notEqual(why, null);
  assert.match(why, new RegExp(String(size)));
  assert.match(why, new RegExp(String(10 * MB)));
  assert.doesNotMatch(why, /is 10 MB — the limit is 10 MB/);
});

test("an empty file is refused, because a 0-byte upload tells an agent nothing", () => {
  const why = uploadRefusal({ name: "empty.txt", size: 0 }, 10 * MB);

  assert.notEqual(why, null);
  assert.match(why as string, /empty\.txt/);
});

/**
 * 🛑 AN UNKNOWN CAP MUST NOT REFUSE EVERYTHING. The cap is served by
 * `/api/whoami`, so it is null until that lands and after a failed fetch. The
 * server is the authority either way; this check only saves a doomed upload.
 */
test("🛑 an unknown cap refuses NOTHING, it does not refuse everything", () => {
  for (const max of [null, undefined, 0, -1, NaN]) {
    assert.equal(
      uploadRefusal({ name: "notes.txt", size: 999 * MB }, max as number),
      null,
      `max=${String(max)} refused a file the server had not been asked about`,
    );
  }
});

// ── the wiring in app.js ─────────────────────────────────────────────────

test("🛑 the drop listener is NOT async, so dataTransfer is read before any await", () => {
  const m = /window\.addEventListener\(\s*"drop",\s*(async\s*)?\(/.exec(
    APP_CODE,
  );
  assert.notEqual(m, null, "no window drop listener found in app.js");
  assert.equal(
    m![1],
    undefined,
    "the drop listener is async; a browser may neuter dataTransfer across an await",
  );
});

test("🛑 the drop listener captures the file list itself, rather than passing dataTransfer on", () => {
  const m = /window\.addEventListener\(\s*"drop",[\s\S]*?\n  \}\);/.exec(
    APP_CODE,
  );
  assert.notEqual(m, null, "no drop listener body found");
  assert.match(
    m![0],
    /Array\.from\(\s*e\.dataTransfer\.files/,
    "the file list is not captured inside the synchronous listener",
  );
});

test("🛑 a drop that DID carry a path still inserts the path, and does not upload", () => {
  const body = bodyOf("handleDrop");

  assert.match(body, /pathsFromUriList\(/);
  assert.match(body, /insertPathsAtCaret\(/);
  // The upload is the OTHER branch, reached only when there is no path.
  assert.match(body, /paths\.length > 0/);
  // 🛑 AND BOTH BRANCHES END IN THE SAME FORMATTER, so an uploaded path and a
  // local one cannot be shown two different ways.
  assert.match(bodyOf("insertPathsAtCaret"), /dropInsertText\(/);
});

test("the upload posts the bytes to /api/uploads with the name in the query", () => {
  const body = bodyOf("uploadOne");

  assert.match(body, /\/api\/uploads\?name=\$\{encodeURIComponent\(/);
  assert.match(body, /method: "POST"/);
  // The File itself is the body. No multipart, matching the server.
  assert.match(body, /body: file/);
});

test("🛑 the client-side cap check is WIRED, not merely exported", () => {
  assert.match(APP_CODE, /uploadRefusal\(/);
  assert.match(APP_CODE, /uploadRefusal,/, "uploadRefusal is not imported");
});

/**
 * lee asked for a visual cue on `#mcp` 20381. The drag-over cue already
 * existed; an upload is not instant, so this is the one that was missing.
 */
test("🛑 an in-flight upload sets a class, and a finally clause removes it", () => {
  const body = bodyOf("uploadDroppedFiles");

  assert.match(body, /classList\.add\("is-uploading"\)/);
  assert.match(
    body,
    /finally/,
    "the in-flight class is not removed on a throw",
  );
  assert.match(body, /classList\.remove\("is-uploading"\)/);
});

test("🛑 the in-flight class has a CSS rule, or the cue is invisible", () => {
  const css = readFileSync(
    new URL("../../web/assets/style.css", import.meta.url),
    "utf8",
  );

  assert.match(css, /\.is-uploading/);
});

test("the served cap reaches the page state, so the check is not comparing against nothing", () => {
  assert.match(APP_CODE, /upload_max_bytes/);
  assert.match(APP_CODE, /uploadMaxBytes/);
});

/**
 * 🛑 THE DEAD HELPER IS GONE, NOT JUST UNUSED. `dropNameText` existed to
 * insert a bare filename, which is the whole defect #507 fixes. An exported
 * function with no caller is what `capture-coverage.ts` already cost us.
 */
test("🛑 dropNameText is no longer imported by app.js", () => {
  assert.doesNotMatch(APP_CODE, /dropNameText/);
});
