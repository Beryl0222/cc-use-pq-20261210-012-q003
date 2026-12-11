import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { test } from "node:test";
import { issue } from "../src/archive.js";
import { jointDesk, issueJoint, verifyJoint } from "../src/joint-desk.js";
import { checkJointPages } from "../src/joint-proof.js";
import { catalogue, fixture, old } from "./fixture.js";

const secondPassage = '<passage id="Note" lang="zh">河畔灯影</passage>';

async function jointFixture() {
  const w = await fixture();
  await writeFile(w.get("old.xml"), old.replace("</article>", secondPassage + "</article>"));
  await w.json("catalogue.json", { ...catalogue, media: [
    ...catalogue.media,
    { id: "Backup", languages: ["zh"], duration: 80, received: 6,
      available: [{ start: 0, stop: 40 }] },
  ] });
  const report = w.get("edition.json");
  const entry = await issue(w.inputs, 22, report);
  const groups = [
    { id: "Folklore", article: "Canal", passages: ["Lead"] },
    { id: "Education", article: "Canal", passages: ["Note"] },
  ];
  const request = { id: "TwinNarration", article: "Canal", first: "Lead", second: "Note",
    language: "zh", medium: "Spare", start: 15, stop: 25, received: 23 };
  const consent = (group: string, passage: string) => ({
    request: "TwinNarration", group, passage, language: "zh", start: 15, stop: 25, observed: 24,
  });
  const packet = (overrides: Record<string, unknown> = {}) => w.json("packet.json", {
    schema: "gazette-joint/1", groups, requests: [request],
    authorizations: [consent("Folklore", "Lead"), consent("Education", "Note")],
    recordings: [{ request: "TwinNarration", medium: "Backup", received: 21 }], ...overrides,
  });
  await packet();
  return { w, report, entry, packet, request, consent };
}

test("a joint narration signs off only with both groups, matching language/range and continuous spare audio", async t => {
  const { w, report } = await jointFixture();
  t.after(w.close);
  const read = (at: number) => jointDesk(report, w.get("catalogue.json"), w.get("packet.json"), at);

  const early = await read(23);
  assert.equal(early.findings[0].status, "awaiting_authorization");
  assert.deepEqual(early.intake.filter(row => row.kind === "request").map(row => row.classification), ["new"]);

  const ready = await read(25);
  assert.equal(ready.findings[0].status, "signed");
  assert.equal(ready.findings[0].spare, "Backup");
  assert.deepEqual(ready.findings[0].passages.map(row => [row.group, row.authorized]),
    [["Folklore", true], ["Education", true]]);
});

test("one passage's consent alone cannot print the whole joint narration", async t => {
  const { w, report, consent } = await jointFixture();
  t.after(w.close);
  await w.json("packet.json", {
    schema: "gazette-joint/1",
    groups: [
      { id: "Folklore", article: "Canal", passages: ["Lead"] },
      { id: "Education", article: "Canal", passages: ["Note"] },
    ],
    requests: [{ id: "TwinNarration", article: "Canal", first: "Lead", second: "Note",
      language: "zh", medium: "Spare", start: 15, stop: 25, received: 23 }],
    authorizations: [consent("Folklore", "Lead")],
    recordings: [{ request: "TwinNarration", medium: "Backup", received: 21 }],
  });
  const result = await jointDesk(report, w.get("catalogue.json"), w.get("packet.json"), 25);
  assert.equal(result.findings[0].status, "awaiting_authorization");
  assert.match(result.findings[0].reasons.join(","), /awaiting_group:Education/);
});

test("language and actual sound range on each authorization must match the joint request", async t => {
  const { w, report, packet, consent } = await jointFixture();
  t.after(w.close);
  await packet({ authorizations: [
    consent("Folklore", "Lead"),
    { ...consent("Education", "Note"), language: "en" },
  ] });
  const wrongLanguage = await jointDesk(report, w.get("catalogue.json"), w.get("packet.json"), 25);
  assert.equal(wrongLanguage.findings[0].status, "awaiting_authorization");
  assert.match(wrongLanguage.findings[0].reasons.join(","), /awaiting_group:Education/);

  await packet({ authorizations: [
    consent("Folklore", "Lead"),
    { ...consent("Education", "Note"), start: 16, stop: 25 },
  ] });
  const wrongRange = await jointDesk(report, w.get("catalogue.json"), w.get("packet.json"), 25);
  assert.match(wrongRange.findings[0].reasons.join(","), /awaiting_group:Education/);
});

test("intake separates half statements, byte-identical repeats and genuine corrections", async t => {
  const { w, report, request, consent } = await jointFixture();
  t.after(w.close);
  const corrected = { ...request, medium: "Primary", received: 26 };
  await w.json("packet.json", {
    schema: "gazette-joint/1",
    groups: [
      { id: "Folklore", article: "Canal", passages: ["Lead"] },
      { id: "Education", article: "Canal", passages: ["Note"] },
    ],
    requests: [request, request, corrected],
    authorizations: [
      { ...consent("Folklore", "Lead"), observed: 24 },
      { ...consent("Education", "Note"), observed: 24 },
      { ...consent("Folklore", "Lead"), observed: 24 },
      { ...consent("Education", "Note"), observed: 24 },
    ],
    recordings: [
      { request: "TwinNarration", medium: "Backup", received: 21 },
      { request: "TwinNarration", medium: "Backup", received: 21 },
    ],
  });
  const result = await jointDesk(report, w.get("catalogue.json"), w.get("packet.json"), 27);
  const requestLedger = result.intake.filter(row => row.kind === "request");
  assert.deepEqual(requestLedger.map(row => row.classification),
    ["new", "repeat", "superseded", "corrected"]);
  assert.deepEqual(
    result.intake.filter(row => row.kind === "authorization" && row.classification === "repeat").length, 2);
  assert.deepEqual(
    result.intake.filter(row => row.kind === "recording" && row.classification === "repeat").length, 1);
  // Only the media id changed: language and actual sound range are unchanged, so both earlier
  // signatures still pin the same range and the corrected request can still be signed as a whole.
  assert.equal(result.findings[0].status, "signed");
});

test("a correction that changes the actual sound range requires both groups to sign again", async t => {
  const { w, report, request, consent } = await jointFixture();
  t.after(w.close);
  const corrected = { ...request, start: 16, received: 26 };
  await w.json("packet.json", {
    schema: "gazette-joint/1",
    groups: [
      { id: "Folklore", article: "Canal", passages: ["Lead"] },
      { id: "Education", article: "Canal", passages: ["Note"] },
    ],
    requests: [request, corrected],
    authorizations: [
      { ...consent("Folklore", "Lead"), observed: 24 },
      { ...consent("Education", "Note"), observed: 24 },
    ],
    recordings: [{ request: "TwinNarration", medium: "Backup", received: 21 }],
  });
  const result = await jointDesk(report, w.get("catalogue.json"), w.get("packet.json"), 27);
  assert.equal(result.findings[0].status, "awaiting_authorization");
  assert.deepEqual(result.findings[0].reasons.filter(reason => reason.startsWith("awaiting_group:")).sort(),
    ["awaiting_group:Education", "awaiting_group:Folklore"]);

  // Re-sign only the first passage: the whole still cannot go to print on one group's approval.
  await w.json("packet.json", {
    schema: "gazette-joint/1",
    groups: [
      { id: "Folklore", article: "Canal", passages: ["Lead"] },
      { id: "Education", article: "Canal", passages: ["Note"] },
    ],
    requests: [request, corrected],
    authorizations: [
      { ...consent("Folklore", "Lead"), observed: 24 },
      { ...consent("Education", "Note"), observed: 24 },
      { ...consent("Folklore", "Lead"), start: 16, observed: 27 },
    ],
    recordings: [{ request: "TwinNarration", medium: "Backup", received: 21 }],
  });
  const half = await jointDesk(report, w.get("catalogue.json"), w.get("packet.json"), 28);
  assert.equal(half.findings[0].status, "awaiting_authorization");
  assert.deepEqual(half.findings[0].passages.map(row => [row.group, row.authorized]),
    [["Folklore", true], ["Education", false]]);

  // Once the second group also signs the new range, both consents target one language and one range.
  await w.json("packet.json", {
    schema: "gazette-joint/1",
    groups: [
      { id: "Folklore", article: "Canal", passages: ["Lead"] },
      { id: "Education", article: "Canal", passages: ["Note"] },
    ],
    requests: [request, corrected],
    authorizations: [
      { ...consent("Folklore", "Lead"), observed: 24 },
      { ...consent("Education", "Note"), observed: 24 },
      { ...consent("Folklore", "Lead"), start: 16, observed: 27 },
      { ...consent("Education", "Note"), start: 16, observed: 28 },
    ],
    recordings: [{ request: "TwinNarration", medium: "Backup", received: 21 }],
  });
  const complete = await jointDesk(report, w.get("catalogue.json"), w.get("packet.json"), 29);
  assert.equal(complete.findings[0].status, "signed");
  assert.deepEqual(complete.findings[0].range, { start: 16, stop: 25 });
});

test("a spare recording without continuous coverage blocks signoff", async t => {
  const { w, report, packet } = await jointFixture();
  t.after(w.close);
  await w.json("catalogue.json", { ...catalogue, media: [
    ...catalogue.media,
    { id: "Backup", languages: ["zh"], duration: 80, received: 6,
      available: [{ start: 0, stop: 18 }, { start: 24, stop: 30 }] },
  ] });
  // Re-issue against this catalogue so the report still binds to its media directory.
  const reissued = w.get("edition-gap.json");
  const { issue } = await import("../src/archive.js");
  await issue(w.inputs, 22, reissued);
  const gap = await jointDesk(reissued, w.get("catalogue.json"), w.get("packet.json"), 25);
  assert.equal(gap.findings[0].status, "spare_gap");
  assert.match(gap.findings[0].reasons.join(","), /spare_Backup:missing_coverage/);
  await packet({ recordings: [] });
  const none = await jointDesk(reissued, w.get("catalogue.json"), w.get("packet.json"), 25);
  assert.equal(none.findings[0].status, "spare_gap");
  assert.match(none.findings[0].reasons.join(","), /spare_missing/);
  void report;
});

test("joint records are immutable, replayable and reject mispasted single-passage panels", async t => {
  const { w, report, entry } = await jointFixture();
  t.after(w.close);
  const jointPath = w.get("joint.json");
  const envelope = await issueJoint(report, w.get("catalogue.json"), w.get("packet.json"), 25, jointPath);
  assert.equal(envelope.joint.signed.length, 1);
  assert.equal((await verifyJoint(report, w.get("catalogue.json"), w.get("packet.json"), jointPath)).verified, true);
  await assert.rejects(
    issueJoint(report, w.get("catalogue.json"), w.get("packet.json"), 25, jointPath), /EEXIST/);

  const jointProof = { schema: "gazette-joint-pages/1", book: "CommunityBook", record: envelope.checksum,
    proofs: [{ request: "TwinNarration", page: 7, panel: "Joint", medium: "Spare",
      spare: "Backup", checkedAt: 26 }] };
  // The regular single-passage proof occupies page 7 / Side independently.
  const singleProof = { schema: "gazette-pages/1", book: "CommunityBook", report: entry.checksum, proofs: [
    { article: "Canal", revision: 1, passage: "Lead", from: 1, to: 4, page: 7,
      panel: "Side", medium: "Primary", checkedAt: 24 },
  ] };
  await Promise.all([w.json("joint-proofs.json", jointProof), w.json("single-proofs.json", singleProof)]);
  const good = await checkJointPages(jointPath, w.get("joint-proofs.json"), report,
    w.get("single-proofs.json"), 27);
  assert.deepEqual(good.audit.map(row => row.code), ["joint_verified"]);
  assert.deepEqual(good.missing, []);
  assert.equal(good.singlePassage.verifiedPanels.length, 1);
  assert.equal(good.singlePassage.verifiedPanels[0], "panel:Side");

  // Pasting the joint narration onto the original single-passage panel is detected.
  await w.json("joint-proofs.json", { ...jointProof, proofs: [
    { ...jointProof.proofs[0], panel: "Side" },
  ] });
  const mispasted = await checkJointPages(jointPath, w.get("joint-proofs.json"), report,
    w.get("single-proofs.json"), 27);
  assert.deepEqual(mispasted.audit.map(row => row.code), ["joint_panel_reused"]);

  // A proof observed before signoff is not accepted; neighbouring independent panels still verify.
  await w.json("joint-proofs.json", { ...jointProof, proofs: [
    { ...jointProof.proofs[0], checkedAt: 20 },
  ] });
  const early = await checkJointPages(jointPath, w.get("joint-proofs.json"), report,
    w.get("single-proofs.json"), 27);
  assert.deepEqual(early.audit.map(row => row.code), ["before_joint_signoff"]);
  assert.equal(early.singlePassage.verifiedPanels[0], "panel:Side");
});

test("non-adjacent passages and mismatched passage language cannot carry a joint narration", async t => {
  const { w, report, packet } = await jointFixture();
  t.after(w.close);
  await packet({ requests: [{ id: "TwinNarration", article: "Canal", first: "Note", second: "Lead",
    language: "zh", medium: "Spare", start: 15, stop: 25, received: 23 }] });
  const reversed = await jointDesk(report, w.get("catalogue.json"), w.get("packet.json"), 25);
  assert.match(reversed.findings[0].reasons.join(","), /passages_not_adjacent/);
  assert.notEqual(reversed.findings[0].status, "signed");

  await writeFile(w.get("old.xml"),
    old.replace("</article>", '<passage id="Note" lang="en">riverside</passage></article>'));
  const other = w.get("edition-en.json");
  const { issue } = await import("../src/archive.js");
  await issue(w.inputs, 22, other);
  const lang = await jointDesk(other, w.get("catalogue.json"), w.get("packet.json"), 25);
  assert.match(lang.findings[0].reasons.join(","), /wrong_language/);
  assert.notEqual(lang.findings[0].status, "signed");
});

test("tampering with the intake packet invalidates joint replay", async t => {
  const { w, report } = await jointFixture();
  t.after(w.close);
  const jointPath = w.get("joint.json");
  await issueJoint(report, w.get("catalogue.json"), w.get("packet.json"), 25, jointPath);
  const bytes = await writeFile(w.get("packet.json"), JSON.stringify({
    schema: "gazette-joint/1",
    groups: [{ id: "Folklore", article: "Canal", passages: ["Lead"] },
      { id: "Education", article: "Canal", passages: ["Note"] }],
    requests: [], authorizations: [], recordings: [],
  }));
  void bytes;
  await assert.rejects(
    verifyJoint(report, w.get("catalogue.json"), w.get("packet.json"), jointPath), /differs/);
});
