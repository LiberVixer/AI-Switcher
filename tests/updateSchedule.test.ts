import test from "node:test";
import assert from "node:assert/strict";
import { failedCheck, updateDue, type UpdateCheck } from "../src/lib/updateSchedule.ts";

test("network failure preserves the available version and retries before tomorrow", () => {
  let check: UpdateCheck = { at: 1, current: "1", available: "2" };
  assert.equal(updateDue(check, 86_400_000), false);
  assert.equal(updateDue(check, 86_400_001), true);
  for (const delay of [5, 10, 20, 40, 60, 60]) {
    check = failedCheck(check, "1", check.at + 86_400_000, "offline");
    assert.equal(check.available, "2");
    assert.equal(check.lastSuccess, 1);
    assert.equal(updateDue(check, check.at + delay * 60_000 - 1), false);
    assert.equal(updateDue(check, check.at + delay * 60_000), true);
  }
  assert.equal(updateDue(check, 0), true);
  assert.equal(updateDue(null, 0), true);
});
