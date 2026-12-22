import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const ids = (file: string) => readFileSync(file, "utf8").trim().split("\n").slice(1)
  .map((row) => row.split("\t")[0]);

test("independent audit is frozen, disjoint, stratified and includes random selections", () => {
  const development = new Set(ids("test/fixtures/radar-audit.tsv"));
  const validation = readFileSync("test/fixtures/radar-validation.tsv", "utf8").trim()
    .split("\n").slice(1).map((row) => {
      const [id, stratum, professional, seniority, geo, reason] = row.split("\t");
      assert.ok(reason && id, row);
      assert.ok(["yes", "no", "uncertain"].includes(professional), row);
      assert.ok(["eligible", "uncertain"].includes(geo), row);
      return { id, stratum, professional, seniority, geo };
    });
  assert.equal(validation.length, 60);
  assert.equal(new Set(validation.map((row) => row.id)).size, validation.length);
  assert.ok(validation.every((row) => !development.has(row.id)));
  assert.ok(validation.filter((row) => row.stratum === "random").length >= 10);
  assert.ok(validation.filter((row) => row.stratum === "eligible-random").length >= 4);
  assert.ok(validation.some((row) => row.seniority === "staff"));
  assert.ok(validation.some((row) => row.seniority === "early"));
  assert.ok(validation.some((row) => row.professional === "uncertain"));
});
