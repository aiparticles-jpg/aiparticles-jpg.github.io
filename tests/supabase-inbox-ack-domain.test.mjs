import test from "node:test";
import assert from "node:assert/strict";
import {
  isAuthorizedInboxProcessorAck, isAcceptedInboxProcessingResult,
  shouldAdvanceInboxSenderSequence, shouldCommitInboxRecipientCursor
} from "../js/supabase-inbox-ack-domain.mjs";
const processor = {};
const otherTab = {};
test("only the exact active processor port can acknowledge its request", () => {
  assert.equal(isAuthorizedInboxProcessorAck({pendingPort:processor,messagePort:processor,processorPort:processor}), true);
  assert.equal(isAuthorizedInboxProcessorAck({pendingPort:processor,messagePort:otherTab,processorPort:processor}), false);
  assert.equal(isAuthorizedInboxProcessorAck({pendingPort:processor,messagePort:processor,processorPort:otherTab}), false);
  assert.equal(isAuthorizedInboxProcessorAck({pendingPort:null,messagePort:processor,processorPort:processor}), false);
});
test("only successful page acknowledgement advances a next sender sequence", () => {
  assert.equal(shouldAdvanceInboxSenderSequence(true,{status:"next"}), true);
  assert.equal(shouldAdvanceInboxSenderSequence(false,{status:"next"}), false);
  assert.equal(shouldAdvanceInboxSenderSequence("QUARANTINED",{status:"next"}), false);
  assert.equal(shouldAdvanceInboxSenderSequence(true,{status:"duplicate"}), false);
  assert.equal(shouldAdvanceInboxSenderSequence(true,{status:"gap"}), false);
});
test("recipient cursor accepts success or quarantine, but never failed processing", () => {
  assert.equal(isAcceptedInboxProcessingResult(true), true);
  assert.equal(isAcceptedInboxProcessingResult("QUARANTINED"), true);
  assert.equal(isAcceptedInboxProcessingResult(false), false);
  assert.equal(isAcceptedInboxProcessingResult(undefined), false);
  assert.equal(shouldCommitInboxRecipientCursor(true,false), true);
  assert.equal(shouldCommitInboxRecipientCursor("QUARANTINED",false), true);
  assert.equal(shouldCommitInboxRecipientCursor(false,false), false);
});
test("quarantine replay never advances the already-committed recipient cursor", () => {
  assert.equal(shouldCommitInboxRecipientCursor(true,true), false);
  assert.equal(shouldCommitInboxRecipientCursor("QUARANTINED",true), false);
});
