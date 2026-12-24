import assert from "node:assert/strict";
import { test } from "node:test";
import { answerParts } from "../lib/citations.ts";

const known = new Set(["D1", "D2", "D3", "D4", "T1"]);
const cites = (text: string) => answerParts(text, known).filter((p) => p.kind === "cite").map((p) => p.kind === "cite" ? p.labels : []);

test("a single label becomes one chip", () => {
  assert.deepEqual(answerParts("Mass allocation [D1].", known), [
    { kind: "text", text: "Mass allocation " }, { kind: "cite", text: "[D1]", labels: ["D1"] }, { kind: "text", text: "." }]);
});

test("grouped labels become one chip each", () => {
  assert.deepEqual(cites("assumptions used [D1, D2, D3, D4]."), [["D1", "D2", "D3", "D4"]]);
  assert.deepEqual(cites("both [D2; T1] and [D3,D4]"), [["D2", "T1"], ["D3", "D4"]]);
  assert.deepEqual(cites("spaces [ D1 , D2 ]"), [["D1", "D2"]]);
});

test("text around and between marks is kept exactly", () => {
  const text = "A [D4]. B [D1, D2, D3, D4]. C";
  assert.equal(answerParts(text, known).map((p) => p.text).join(""), text);
});

test("marks with no known source stay text", () => {
  assert.deepEqual(answerParts("see [D9] and [T7, D8]", known), [{ kind: "text", text: "see [D9] and [T7, D8]" }]);
  assert.deepEqual(cites("partly [D1, D9]"), [["D1", "D9"]]); // D9 is shown as plain text inside the chip group
  assert.deepEqual(answerParts("not a mark [X1] or [D]", known), [{ kind: "text", text: "not a mark [X1] or [D]" }]);
});
