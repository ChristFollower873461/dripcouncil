#!/usr/bin/env node

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { isPlainCase, isSafeLocalPath, isValidBallot } from "./public-contracts.mjs";

const caseFile = JSON.parse(await readFile("cases/case_015.json", "utf8"));

assert.equal(isSafeLocalPath("/fifth-seat.html?case=case_015"), true);
assert.equal(isSafeLocalPath("/#live-case"), true);
assert.equal(isSafeLocalPath("//attacker.example"), false);
assert.equal(isSafeLocalPath("/\\\\attacker.example"), false);
assert.equal(isSafeLocalPath("/safe/../admin"), false);
assert.equal(isSafeLocalPath("https://attacker.example"), false);

assert.equal(isPlainCase(caseFile, "case_015"), true);
assert.equal(isValidBallot(caseFile.sample_ballot, "case_015"), true);

const unsafeLaunch = structuredClone(caseFile);
unsafeLaunch.launch.path = "/\\\\attacker.example";
assert.equal(isPlainCase(unsafeLaunch, "case_015"), false);

const oversizedSignals = structuredClone(caseFile);
oversizedSignals.public_signals = Array.from({ length: 13 }, (_, index) => `Signal ${index}`);
assert.equal(isPlainCase(oversizedSignals, "case_015"), false);

const extraBallotField = structuredClone(caseFile);
extraBallotField.sample_ballot.private_reasoning = "must not enter the public ballot";
assert.equal(isPlainCase(extraBallotField, "case_015"), false);

assert.equal(isSafeLocalPath("/safe\u0000path"), false);
assert.equal(isSafeLocalPath("/safe\npath"), false);

const deadEndCase = JSON.parse(await readFile("cases/case_016.json", "utf8"));
assert.equal(isPlainCase(deadEndCase, "case_016"), true);

const deadEndMissingRecovery = structuredClone(deadEndCase);
delete deadEndMissingRecovery.launch.recovery_path;
assert.equal(isPlainCase(deadEndMissingRecovery, "case_016"), false);

const deadEndWrongStatus = structuredClone(deadEndCase);
deadEndWrongStatus.launch.expected_status = 500;
assert.equal(isPlainCase(deadEndWrongStatus, "case_016"), false);

const publicPageWithRecovery = structuredClone(caseFile);
publicPageWithRecovery.launch.recovery_path = "/fixtures/case_015.html";
assert.equal(isPlainCase(publicPageWithRecovery, "case_015"), false);

assert.equal(isValidBallot({ ...caseFile.sample_ballot, confidence: Number.NaN }, "case_015"), false);
assert.equal(isValidBallot({ ...caseFile.sample_ballot, world: "unknown_world" }, "case_015"), false);
assert.equal(isValidBallot({ ...caseFile.sample_ballot, elapsed_ms: 3_600_001 }, "case_015"), false);
assert.equal(isValidBallot({ ...caseFile.sample_ballot, elapsed_ms: 1.5 }, "case_015"), false);

console.log("Public case and navigation contracts passed 22 checks.");
