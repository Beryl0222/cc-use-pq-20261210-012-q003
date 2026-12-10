import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { issue } from "../src/archive.js";
import { readRules } from "../src/catalogue.js";
import { desk } from "../src/copydesk.js";
import { issueJoint, jointDesk, readJointDesk } from "../src/joint.js";
import { checkPages } from "../src/page-proof.js";
import { receipt } from "../src/receipts.js";
import { review } from "../src/review.js";

const article = '<article id="Fest" revision="1" received="10" publisher="Society">'
  + '<passage id="Tale" lang="zh">古时渡口</passage>'
  + '<passage id="Moral" lang="zh">勤俭传家</passage>'
  + '<cite passage="Tale" from="0" to="1" media="Guide" start="200" stop="210"/>'
  + '<cite passage="Moral" from="3" to="4" media="Guide" start="220" stop="230"/>'
  + '<join passage="Tale" from="1" to="4" then="Moral" then-from="0" then-to="3"'
  + ' media="Guide" start="100" stop="160" alternate="Spare"/>'
  + '</article>';

const rules = {
  book: "CommunityBook",
  ownership: [{ article: "Fest", publisher: "Society" }],
  media: [
    { id: "Guide", languages: ["zh"], duration: 300, received: 10,
      available: [{ start: 100, stop: 170 }, { start: 200, stop: 240 }] },
    { id: "Spare", languages: ["zh"], duration: 300, received: 10,
      available: [{ start: 90, stop: 180 }] },
  ],
  stamps: [
    { article: "Fest", passage: "Moral", group: "Education" },
    { article: "Fest", passage: "Tale", group: "Folklore" },
  ],
};

const folk = { id: "ConsentFolk", article: "Fest", revision: 1, passage: "Tale", then: "Moral",
  group: "Folklore", language: "zh", start: 100, stop: 160, received: 20 };
const edu = { id: "ConsentEdu", article: "Fest", revision: 1, passage: "Tale", then: "Moral",
  group: "Education", language: "zh", start: 100, stop: 160, received: 21 };
const fix = { id: "Fix", article: "Fest", revision: 1, passage: "Moral", from: 1, to: 2,
  proposed: "礼", editor: "Editor", received: 24 };

const taleProof = { article: "Fest", revision: 1, passage: "Tale", from: 0, to: 1,
  page: 30, panel: "Lead", medium: "Guide", checkedAt: 26 };
const moralProof = { article: "Fest", revision: 1, passage: "Moral", from: 3, to: 4,
  page: 30, panel: "Side", medium: "Guide", checkedAt: 26 };
const jointProof = { article: "Fest", revision: 1, passage: "Tale", from: 1, to: 4,
  then: "Moral", thenFrom: 0, thenTo: 3, page: 31, panel: "Joint", medium: "Guide", checkedAt: 26 };

async function jointFixture(catalogue: unknown = rules, content = article) {
  const path = await mkdtemp(join(tmpdir(), "gazette-joint-"));
  const get = (name: string) => join(path, name);
  const json = (name: string, value: unknown) => writeFile(get(name), JSON.stringify(value));
  await Promise.all([
    writeFile(get("fest.xml"), content),
    json("catalogue.json", catalogue),
    json("sources.json", { sources: [{ id: "Fest", file: "fest.xml" }] }),
  ]);
  return { get, json, inputs: { manifest: get("sources.json"), catalogue: get("catalogue.json"), width: 4096 },
    close: () => rm(path, { recursive: true, force: true }) };
}

function mediaOf(catalogue: unknown) {
  return new Map(readRules(catalogue).media.map(row => [row.id, row]));
}

const source = (text: string) => receipt("Fest", Buffer.from(text), 4096).editions[0];

test("joint review needs adjacent same-language segments and a continuous backup recording", () => {
  const found = review(source(article), mediaOf(rules), 30);
  assert.deepEqual(found.outcomes.map(row => row.status), ["approved", "approved"]);
  assert.equal(found.joints.length, 1);
  const joint = found.joints[0];
  assert.equal(joint.status, "approved");
  assert.equal(joint.selected, "Guide");
  assert.equal(joint.language, "zh");
  assert.equal(joint.quoted, "时渡口勤俭传");
  assert.deepEqual(joint.review.map(row => row.status), ["available", "available"]);

  const shortSpare = { ...rules, media: [rules.media[0],
    { ...rules.media[1], available: [{ start: 100, stop: 140 }] }] };
  assert.equal(review(source(article), mediaOf(shortSpare), 30).joints[0].status, "backup_short");
  assert.equal(review(source(article.replace(' alternate="Spare"', "")), mediaOf(rules), 30)
    .joints[0].status, "backup_missing");
  const withdrawn = { ...rules, media: [{ ...rules.media[0], withdrawn: 25 }, rules.media[1]] };
  const stalled = review(source(article), mediaOf(withdrawn), 30).joints[0];
  assert.equal(stalled.status, "unresolved");
  assert.equal(stalled.review[0].status, "withdrawn");
});

test("joint review rejects broken or misplaced spans while single guides keep working", () => {
  const media = mediaOf(rules);
  const apart = article
    .replace('then="Moral"', 'then="Third"')
    .replace("</article>", '<passage id="Third" lang="zh">渔火唱</passage></article>');
  const moved = review(source(apart), media, 30);
  assert.equal(moved.joints[0].status, "not_adjacent");
  assert.deepEqual(moved.outcomes.map(row => row.status), ["approved", "approved"]);
  const foreign = article.replace('<passage id="Moral" lang="zh">', '<passage id="Moral" lang="en">');
  assert.equal(review(source(foreign), media, 30).joints[0].status, "language_mismatch");
  assert.equal(review(source(article.replace('to="4" then=', 'to="3" then=')), media, 30)
    .joints[0].status, "broken_span");
  assert.equal(review(source(article.replace('then-from="0"', 'then-from="1"')), media, 30)
    .joints[0].status, "broken_span");
  assert.equal(review(source(article.replace('then="Moral"', 'then="Missing"')), media, 30)
    .joints[0].status, "bad_passage");
  assert.equal(review(source(article.replace('then-to="3"', 'then-to="9"')), media, 30)
    .joints[0].status, "bad_excerpt");
  const overlapping = '<cite passage="Tale" from="2" to="4" media="Guide" start="230" stop="240"/>';
  const disputed = review(source(article.replace("</article>", overlapping + "</article>")), media, 30);
  assert.equal(disputed.joints[0].status, "clash");
  assert.deepEqual(disputed.outcomes.map(row => row.status), ["approved", "approved", "clash"]);
});

test("joint desk signs the whole only with both clear consents on the actual sound range", async t => {
  const w = await jointFixture();
  t.after(w.close);
  const archive = w.get("edition.json");
  const { checksum } = await issue(w.inputs, 22, archive);
  const intake = w.get("intake.json");
  const write = (consents: unknown[]) =>
    w.json("intake.json", { schema: "gazette-joints/1", report: checksum, consents, corrections: [] });
  const read = () => jointDesk(archive, w.inputs.catalogue, intake, 25);

  await write([folk, edu]);
  const signed = await read();
  assert.equal(signed.joints[0].status, "signed");
  assert.deepEqual(signed.joints[0].stamps, { first: "Folklore", second: "Education" });
  assert.deepEqual(signed.joints[0].groups.map(row => [row.group, row.state]),
    [["Education", "clear"], ["Folklore", "clear"]]);
  assert.equal(signed.signed.length, 1);
  assert.equal(signed.signed[0].medium, "Guide");
  assert.deepEqual(signed.unknownConsents, []);

  await write([folk]);
  const half = await read();
  assert.equal(half.joints[0].status, "awaiting_consent");
  assert.deepEqual(half.joints[0].groups.map(row => [row.group, row.state]),
    [["Education", "missing"], ["Folklore", "clear"]]);
  assert.equal(half.signed.length, 0);

  await write([folk, { ...edu, start: 120 }]);
  assert.equal((await read()).joints[0].groups[0].state, "half_declaration");
  await write([folk, { ...edu, language: "en" }]);
  assert.equal((await read()).joints[0].groups[0].state, "language_mismatch");
  await write([folk, { ...edu, start: 90 }]);
  assert.equal((await read()).joints[0].groups[0].state, "range_mismatch");

  await write([folk, folk, edu]);
  const repeated = await read();
  assert.equal(repeated.joints[0].status, "signed");
  assert.equal(repeated.joints[0].groups.find(row => row.group === "Folklore")?.repeats, 1);

  await write([folk, { ...folk, stop: 150 }, edu]);
  const disputed = await read();
  assert.equal(disputed.joints[0].status, "consent_disputed");
  assert.equal(disputed.joints[0].groups.find(row => row.group === "Folklore")?.state, "disputed");
});

test("a later correction on either segment holds the whole joint while both consents stand", async t => {
  const w = await jointFixture();
  t.after(w.close);
  const archive = w.get("edition.json");
  const { checksum } = await issue(w.inputs, 22, archive);
  const intake = w.get("intake.json");
  const write = (corrections: unknown[]) => w.json("intake.json",
    { schema: "gazette-joints/1", report: checksum, consents: [folk, edu], corrections });
  const read = () => jointDesk(archive, w.inputs.catalogue, intake, 30);

  await write([fix]);
  const held = await read();
  assert.equal(held.joints[0].status, "correction_pending");
  assert.deepEqual(held.joints[0].groups.map(row => row.state), ["clear", "clear"]);
  assert.deepEqual(held.joints[0].corrections,
    [{ id: "Fix", state: "pending", repeats: 0, passage: "Moral", from: 1, to: 2 }]);
  assert.equal(held.signed.length, 0);

  await write([{ ...fix, passage: "Tale" }]);
  assert.equal((await read()).joints[0].status, "correction_pending");

  await write([fix, fix]);
  const repeated = await read();
  assert.equal(repeated.joints[0].status, "correction_pending");
  assert.equal(repeated.joints[0].corrections[0].repeats, 1);

  await write([fix, { ...fix, proposed: "义" }]);
  assert.equal((await read()).joints[0].status, "correction_disputed");

  await write([{ ...fix, from: 3, to: 4 }]);
  const outside = await read();
  assert.equal(outside.joints[0].status, "signed");
  assert.deepEqual(outside.unrelatedCorrections, ["Fix"]);

  await write([{ ...fix, revision: 2 }]);
  assert.deepEqual((await read()).unrelatedCorrections, ["Fix"]);
});

test("joint desk files stray declarations and refuses foreign catalogues or reports", async t => {
  const w = await jointFixture();
  t.after(w.close);
  const archive = w.get("edition.json");
  const { checksum } = await issue(w.inputs, 22, archive);
  const intake = w.get("intake.json");
  await w.json("intake.json", { schema: "gazette-joints/1", report: checksum,
    consents: [folk, edu, { ...edu, id: "Stray", group: "Sports" }, { ...edu, id: "Lost", passage: "Other" }],
    corrections: [] });
  const found = await jointDesk(archive, w.inputs.catalogue, intake, 25);
  assert.equal(found.joints[0].status, "signed");
  assert.deepEqual(found.misdirectedConsents, ["Stray"]);
  assert.deepEqual(found.unknownConsents, ["Lost"]);

  await w.json("intake.json", { schema: "gazette-joints/1", report: "a".repeat(64),
    consents: [], corrections: [] });
  await assert.rejects(jointDesk(archive, w.inputs.catalogue, intake, 25), /another report/);
  await w.json("catalogue.json", { ...rules, book: "OtherBook" });
  await w.json("intake.json", { schema: "gazette-joints/1", report: checksum,
    consents: [folk, edu], corrections: [] });
  await assert.rejects(jointDesk(archive, w.inputs.catalogue, intake, 25), /catalogue changed/);
});

test("joint desk waits when stamps are missing or the backup recording is short", async t => {
  const { stamps: _stamps, ...noStamps } = rules;
  const w = await jointFixture(noStamps);
  t.after(w.close);
  const archive = w.get("edition.json");
  const { checksum } = await issue(w.inputs, 22, archive);
  await w.json("intake.json", { schema: "gazette-joints/1", report: checksum,
    consents: [folk, edu], corrections: [] });
  const unstamped = await jointDesk(archive, w.inputs.catalogue, w.get("intake.json"), 25);
  assert.equal(unstamped.joints[0].status, "unstamped");
  assert.deepEqual(unstamped.joints[0].stamps, { first: null, second: null });

  const shortSpare = { ...rules, media: [rules.media[0],
    { ...rules.media[1], available: [{ start: 100, stop: 140 }] }] };
  const other = await jointFixture(shortSpare);
  t.after(other.close);
  const second = other.get("edition.json");
  const again = await issue(other.inputs, 22, second);
  await other.json("intake.json", { schema: "gazette-joints/1", report: again.checksum,
    consents: [folk, edu], corrections: [] });
  const held = await jointDesk(second, other.inputs.catalogue, other.get("intake.json"), 25);
  assert.equal(held.joints[0].reviewStatus, "backup_short");
  assert.equal(held.joints[0].status, "media_pending");
  assert.equal(held.signed.length, 0);
});

test("single-segment guides keep publishing through the existing desk", async t => {
  const w = await jointFixture();
  t.after(w.close);
  const archive = w.get("edition.json");
  await issue(w.inputs, 22, archive);
  const work = await desk(archive);
  assert.deepEqual(work.placements.map(row => [row.passage, row.from, row.to]),
    [["Moral", 3, 4], ["Tale", 0, 1]]);
  assert.deepEqual(work.pending, []);
});

test("joint proofs verify on their own page and expose pasting onto a single panel", async t => {
  const w = await jointFixture();
  t.after(w.close);
  const archive = w.get("edition.json");
  const { checksum } = await issue(w.inputs, 22, archive);
  await w.json("intake.json", { schema: "gazette-joints/1", report: checksum,
    consents: [folk, edu], corrections: [] });
  const signoff = w.get("signoff.json");
  const envelope = await issueJoint(archive, w.inputs.catalogue, w.get("intake.json"), 25, signoff);
  assert.equal(envelope.desk.signed.length, 1);
  assert.equal((await readJointDesk(signoff)).checksum, envelope.checksum);
  const proofs = w.get("proofs.json");
  const write = (rows: unknown[]) => w.json("proofs.json",
    { schema: "gazette-pages/1", book: "CommunityBook", report: checksum, proofs: rows });

  await write([taleProof, moralProof, jointProof]);
  const clean = await checkPages(archive, proofs, 26, signoff);
  assert.deepEqual(clean.audit.map(row => row.code), ["verified", "verified"]);
  assert.deepEqual(clean.jointAudit.map(row => row.code), ["verified"]);
  assert.deepEqual(clean.missing, []);
  assert.deepEqual(clean.missingJoints, []);

  await write([taleProof, moralProof, { ...jointProof, page: 30, panel: "Lead" }]);
  const pasted = await checkPages(archive, proofs, 26, signoff);
  assert.deepEqual(pasted.audit.map(row => row.code), ["verified", "verified"]);
  assert.deepEqual(pasted.jointAudit.map(row => row.code), ["joint_on_single_panel"]);
  assert.equal(pasted.missingJoints.length, 1);
  assert.equal(pasted.missing.length, 0);

  await write([taleProof, moralProof, { ...jointProof, checkedAt: 24 }]);
  assert.deepEqual((await checkPages(archive, proofs, 26, signoff)).jointAudit.map(row => row.code),
    ["before_signoff"]);
  await write([taleProof, moralProof, { ...jointProof, medium: "Spare" }]);
  assert.deepEqual((await checkPages(archive, proofs, 26, signoff)).jointAudit.map(row => row.code),
    ["wrong_medium"]);
  await write([taleProof, moralProof, { ...jointProof, thenTo: 2 }]);
  assert.deepEqual((await checkPages(archive, proofs, 26, signoff)).jointAudit.map(row => row.code),
    ["unknown_citation"]);
  await write([taleProof, moralProof, jointProof, { ...jointProof, panel: "Back" }]);
  assert.deepEqual((await checkPages(archive, proofs, 26, signoff)).jointAudit.map(row => row.code),
    ["competing_positions", "competing_positions"]);
  await write([taleProof, moralProof, jointProof, jointProof]);
  assert.deepEqual((await checkPages(archive, proofs, 26, signoff)).jointAudit.map(row => row.code),
    ["verified"]);

  await write([taleProof, moralProof, jointProof]);
  const unsigned = await checkPages(archive, proofs, 26);
  assert.deepEqual(unsigned.audit.map(row => row.code), ["verified", "verified"]);
  assert.deepEqual(unsigned.jointAudit.map(row => row.code), ["unknown_citation"]);
});

test("joint sign-off is bound to its own edition report and bytes", async t => {
  const w = await jointFixture();
  t.after(w.close);
  const first = w.get("first.json");
  const second = w.get("second.json");
  const a = await issue(w.inputs, 22, first);
  const b = await issue(w.inputs, 23, second);
  await w.json("intake.json", { schema: "gazette-joints/1", report: b.checksum,
    consents: [folk, edu], corrections: [] });
  const foreign = w.get("foreign.json");
  await issueJoint(second, w.inputs.catalogue, w.get("intake.json"), 25, foreign);
  await w.json("proofs.json", { schema: "gazette-pages/1", book: "CommunityBook",
    report: a.checksum, proofs: [taleProof, moralProof, jointProof] });
  await assert.rejects(checkPages(first, w.get("proofs.json"), 26, foreign), /different edition report/);

  const signoff = w.get("signoff.json");
  await w.json("intake.json", { schema: "gazette-joints/1", report: a.checksum,
    consents: [folk, edu], corrections: [] });
  await issueJoint(first, w.inputs.catalogue, w.get("intake.json"), 25, signoff);
  const tampered = JSON.parse(await readFile(signoff, "utf8"));
  tampered.desk.cutoff = 26;
  await writeFile(signoff, JSON.stringify(tampered));
  await assert.rejects(checkPages(first, w.get("proofs.json"), 26, signoff), /checksum mismatch/);
});
