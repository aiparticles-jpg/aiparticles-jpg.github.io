import test from "node:test";
import assert from "node:assert/strict";
import { chooseInboxProcessorPort } from "../js/sharedworker-tab-routing.mjs";

test("focused visible tab becomes the Inbox processor", () => {
  const a = {}, b = {};
  const activity = new Map([
    [a, { visible: true, focused: false, updatedAt: 10 }],
    [b, { visible: true, focused: true, updatedAt: 20 }]
  ]);
  assert.equal(chooseInboxProcessorPort([a, b], activity, a), b);
});

test("most recently focused visible tab wins", () => {
  const a = {}, b = {};
  const activity = new Map([
    [a, { visible: true, focused: true, updatedAt: 10 }],
    [b, { visible: true, focused: true, updatedAt: 20 }]
  ]);
  assert.equal(chooseInboxProcessorPort([a, b], activity, a), b);
});

test("visible tab is preferred when no tab reports focus", () => {
  const a = {}, b = {};
  const activity = new Map([
    [a, { visible: false, focused: false, updatedAt: 30 }],
    [b, { visible: true, focused: false, updatedAt: 10 }]
  ]);
  assert.equal(chooseInboxProcessorPort([a, b], activity, a), b);
});

test("keeps the current processor when all tabs are hidden", () => {
  const a = {}, b = {};
  const activity = new Map([
    [a, { visible: false, focused: false, updatedAt: 10 }],
    [b, { visible: false, focused: false, updatedAt: 20 }]
  ]);
  assert.equal(chooseInboxProcessorPort([a, b], activity, a), a);
});

test("falls back to a connected port if the current processor disconnected", () => {
  const a = {}, b = {}, gone = {};
  assert.equal(chooseInboxProcessorPort([a, b], new Map(), gone), a);
});

test("returns null when no connected tabs remain", () => {
  assert.equal(chooseInboxProcessorPort([], new Map(), null), null);
});
