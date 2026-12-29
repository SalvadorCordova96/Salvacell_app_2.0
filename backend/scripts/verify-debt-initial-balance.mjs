import assert from "node:assert/strict";
import { financialDebtInitialBalanceCents } from "../http/finance-common.ts";

assert.equal(financialDebtInitialBalanceCents("", "900"), 90_000, "A blank displayed default must use the original amount as the initial balance");
assert.equal(financialDebtInitialBalanceCents("600", "600"), 60_000, "A manually entered balance must persist");
assert.equal(financialDebtInitialBalanceCents("0", "900"), 0, "An explicit zero balance must remain zero");
console.log("PASS: default, manual, and explicit-zero initial debt balances are distinct and preserved.");
