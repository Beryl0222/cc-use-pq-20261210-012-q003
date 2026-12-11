import { digest, readReport, writeNew } from "./archive.js";
import { coverage, fields, identifier, integer, order, readRules, rows, type Medium, type Window } from "./catalogue.js";
import type { Report } from "./archive.js";
import { jsonInput } from "./inputs.js";

interface JointGroup {
  id: string;
  article: string;
  passages: string[];
}
interface JointRequest {
  id: string;
  article: string;
  first: string;
  second: string;
  language: string;
  medium: string;
  start: number;
  stop: number;
  received: number;
}
interface JointAuthorization {
  request: string;
  group: string;
  passage: string;
  language: string;
  start: number;
  stop: number;
  observed: number;
}
interface JointRecording {
  request: string;
  medium: string;
  received: number;
}
interface JointPacket {
  groups: JointGroup[];
  requests: JointRequest[];
  authorizations: JointAuthorization[];
  recordings: JointRecording[];
}

export interface IntakeEntry {
  kind: "request" | "authorization" | "recording";
  id: string;
  received: number;
  classification: "new" | "repeat" | "corrected" | "superseded";
}

export interface JointFinding {
  id: string;
  article: string;
  revision: number;
  passages: { id: string; language: string; group: string; authorized: boolean;
    authorizations: JointAuthorization[] }[];
  medium: string;
  spare: string | null;
  range: Window;
  status: "signed" | "awaiting_authorization" | "spare_gap" | "not_ready";
  reasons: string[];
}

function parseGroup(value: unknown): JointGroup {
  const row = fields(value, ["id", "article", "passages"], "joint group");
  const passages = rows(row.passages, 256, item => identifier(item, "group passage"));
  if (passages.length === 0 || new Set(passages).size !== passages.length) {
    throw new Error("joint group needs unique passages");
  }
  return { id: identifier(row.id, "group"), article: identifier(row.article, "article"), passages };
}

function parseRequest(value: unknown): JointRequest {
  const row = fields(value, ["id", "article", "first", "second", "language", "medium", "start", "stop",
    "received"], "joint request");
  const start = integer(row.start, "joint media start");
  if (row.first === row.second) throw new Error("joint request needs two distinct passages");
  return {
    id: identifier(row.id, "joint request"), article: identifier(row.article, "article"),
    first: identifier(row.first, "first passage"), second: identifier(row.second, "second passage"),
    language: identifier(row.language, "language"), medium: identifier(row.medium, "joint medium"),
    start, stop: integer(row.stop, "joint media stop", start + 1),
    received: integer(row.received, "joint request receipt"),
  };
}

function parseAuthorization(value: unknown): JointAuthorization {
  const row = fields(value, ["request", "group", "passage", "language", "start", "stop", "observed"],
    "joint authorization");
  const start = integer(row.start, "authorization media start");
  return {
    request: identifier(row.request, "joint request"), group: identifier(row.group, "group"),
    passage: identifier(row.passage, "passage"), language: identifier(row.language, "authorization language"),
    start, stop: integer(row.stop, "authorization media stop", start + 1),
    observed: integer(row.observed, "authorization observation"),
  };
}

function parseRecording(value: unknown): JointRecording {
  const row = fields(value, ["request", "medium", "received"], "spare recording");
  return { request: identifier(row.request, "joint request"), medium: identifier(row.medium, "spare medium"),
    received: integer(row.received, "spare recording receipt") };
}

async function readPacket(path: string, cutoff: number): Promise<JointPacket> {
  const value = fields(await jsonInput(path), ["schema", "groups", "requests", "authorizations", "recordings"],
    "joint packet");
  if (value.schema !== "gazette-joint/1") throw new Error("invalid joint packet version");
  const groups = rows(value.groups, 64, parseGroup);
  if (groups.length === 0 || new Set(groups.map(row => row.id)).size !== groups.length) {
    throw new Error("joint packet needs unique groups");
  }
  const requests = rows(value.requests, 2000, parseRequest).filter(row => row.received <= cutoff);
  const authorizations = rows(value.authorizations, 8000, parseAuthorization).filter(row => row.observed <= cutoff);
  const recordings = rows(value.recordings, 4000, parseRecording).filter(row => row.received <= cutoff);
  return { groups, requests, authorizations, recordings };
}

function passageOwner(groups: readonly JointGroup[], article: string, passage: string) {
  const matches = groups.filter(group => group.article === article && group.passages.includes(passage));
  if (matches.length > 1) throw new Error("passage " + passage + " is claimed by several groups");
  return matches[0]?.id;
}

function locatePassage(report: Report, articleId: string, passageId: string) {
  const article = report.articles.find(row => row.article === articleId);
  if (!article) return undefined;
  const passage = article.passages.find(row => row.id === passageId);
  return passage ? { article, passage } : undefined;
}

/** Adjacent = consecutive passages of the same article with no other passage between them. */
function adjacent(report: Report, articleId: string, first: string, second: string) {
  const article = report.articles.find(row => row.article === articleId);
  if (!article) return false;
  const ordered = article.passages.slice().sort((a, b) => a.begin - b.begin);
  const index = ordered.findIndex(row => row.id === first);
  return index >= 0 && ordered[index + 1]?.id === second;
}

function usable(media: ReadonlyMap<string, Medium>, id: string, language: string, range: Window, cutoff: number) {
  const item = media.get(id);
  if (!item) return { ok: false, reason: "medium_missing" };
  if (item.received > cutoff) return { ok: false, reason: "medium_not_received" };
  if (item.withdrawn !== undefined && item.withdrawn <= cutoff) return { ok: false, reason: "medium_withdrawn" };
  if (!item.languages.includes(language)) return { ok: false, reason: "wrong_language" };
  if (item.duration < range.stop) return { ok: false, reason: "outside_media" };
  const gaps = coverage(item.available, range);
  return gaps.length ? { ok: false, reason: "missing_coverage", gaps } : { ok: true, reason: "ready" };
}

export async function jointDesk(reportPath: string, cataloguePath: string, packetPath: string, cutoff: number) {
  integer(cutoff, "cutoff");
  const issued = await readReport(reportPath);
  const report = issued.report;
  integer(cutoff, "cutoff", report.cutoff);
  const rules = readRules(await jsonInput(cataloguePath));
  if (digest(rules) !== report.catalogue) throw new Error("catalogue does not match the issued report");
  const media = new Map(rules.media.map(row => [row.id, row]));
  const packet = await readPacket(packetPath, cutoff);

  // Intake ledger: distinguish the first statement, byte-identical repeats and genuine corrections.
  const intake: IntakeEntry[] = [];
  const requestVersions = new Map<string, JointRequest[]>();
  for (const request of packet.requests.slice().sort((a, b) => a.received - b.received || order(a.id, b.id))) {
    const versions = requestVersions.get(request.id) ?? [];
    const fingerprint = digest(request);
    let classification: IntakeEntry["classification"];
    if (versions.length === 0) {
      classification = "new";
    } else if (digest(versions.at(-1)!) === fingerprint) {
      classification = "repeat";
    } else {
      classification = "corrected";
      const prior = versions.at(-1)!;
      intake.push({ kind: "request", id: request.id, received: prior.received, classification: "superseded" });
    }
    versions.push(request);
    requestVersions.set(request.id, versions);
    intake.push({ kind: "request", id: request.id, received: request.received, classification });
  }
  const authSeen = new Set<string>();
  for (const auth of packet.authorizations.slice().sort((a, b) => a.observed - b.observed || order(a.group, b.group))) {
    const key = digest(auth);
    intake.push({ kind: "authorization", id: auth.request + "/" + auth.group, received: auth.observed,
      classification: authSeen.has(key) ? "repeat" : "new" });
    authSeen.add(key);
  }
  const recSeen = new Set<string>();
  for (const recording of packet.recordings.slice().sort((a, b) => a.received - b.received || order(a.medium, b.medium))) {
    const key = digest(recording);
    intake.push({ kind: "recording", id: recording.request + "/" + recording.medium, received: recording.received,
      classification: recSeen.has(key) ? "repeat" : "new" });
    recSeen.add(key);
  }

  const findings: JointFinding[] = [];
  for (const [id, versions] of [...requestVersions].sort(([a], [b]) => order(a, b))) {
    const request = versions.at(-1)!;
    const reasons: string[] = [];
    const firstLocation = locatePassage(report, request.article, request.first);
    const secondLocation = locatePassage(report, request.article, request.second);
    if (!firstLocation || !secondLocation) reasons.push("bad_passage");
    if (!adjacent(report, request.article, request.first, request.second)) reasons.push("passages_not_adjacent");
    let sameLanguage = true;
    if (firstLocation && secondLocation) {
      const languages = new Set([firstLocation.passage.language, secondLocation.passage.language, request.language]);
      if (languages.size !== 1) {
        reasons.push("wrong_language");
        sameLanguage = false;
      }
    }
    const range = { start: request.start, stop: request.stop };
    const primary = usable(media, request.medium, request.language, range, cutoff);
    if (!primary.ok) reasons.push("primary_" + primary.reason);
    const spareRecordings = packet.recordings
      .filter(row => row.request === id && row.medium !== request.medium)
      .sort((a, b) => a.received - b.received || order(a.medium, b.medium));
    let spare: string | null = null;
    const spareProblems: string[] = [];
    for (const recording of spareRecordings) {
      const state = usable(media, recording.medium, request.language, range, cutoff);
      if (state.ok) { spare = recording.medium; break; }
      spareProblems.push(recording.medium + ":" + state.reason);
    }
    if (!spare) reasons.push(spareProblems.length ? "spare_" + spareProblems.join(",") : "spare_missing");

    const passageRows = [request.first, request.second].map(passageId => {
      const owner = passageOwner(packet.groups, request.article, passageId);
      if (!owner) reasons.push("passage_without_group:" + passageId);
      // A correction keeps consents that still pin the same language and actual sound range:
      // the first group's earlier signature remains valid, but printing still waits for the second.
      const matching = packet.authorizations.filter(auth => {
        if (auth.request !== id || auth.passage !== passageId || auth.group !== owner) return false;
        if (auth.language !== request.language || auth.start !== request.start || auth.stop !== request.stop) {
          return false;
        }
        return versions.some(version => auth.observed >= version.received
          && version.language === auth.language && version.start === auth.start && version.stop === auth.stop);
      });
      if (!owner || matching.length === 0) reasons.push("awaiting_group:" + (owner ?? passageId));
      return { id: passageId, language: request.language, group: owner ?? "",
        authorized: matching.length > 0, authorizations: matching };
    });
    const bothAuthorized = passageRows.every(row => row.authorized) && sameLanguage;
    let status: JointFinding["status"];
    if (reasons.length === 0 && bothAuthorized && spare) status = "signed";
    else if (!bothAuthorized) status = "awaiting_authorization";
    else if (!spare) status = "spare_gap";
    else status = "not_ready";
    findings.push({ id, article: request.article,
      revision: firstLocation?.article.revision ?? 0, passages: passageRows,
      medium: request.medium, spare, range, status, reasons: [...new Set(reasons)].sort(order) });
  }

  const review = {
    schema: "gazette-joint-review/1", book: report.book, report: issued.checksum, cutoff,
    packet: digest(packet), intake: intake.sort((a, b) => a.received - b.received || order(a.kind, b.kind)
      || order(a.id, b.id)), findings,
  };
  return review;
}

export type JointReview = Awaited<ReturnType<typeof jointDesk>>;

export async function issueJoint(reportPath: string, cataloguePath: string, packetPath: string,
  cutoff: number, output: string) {
  const review = await jointDesk(reportPath, cataloguePath, packetPath, cutoff);
  const signed = review.findings.filter(row => row.status === "signed").map(row => ({
    id: row.id, article: row.article, revision: row.revision,
    passages: row.passages.map(({ id, group }) => ({ id, group })),
    medium: row.medium, spare: row.spare, range: row.range,
    authorizations: row.passages.flatMap(passage => passage.authorizations.map(auth => ({
      group: auth.group, passage: auth.passage, observed: auth.observed,
    }))),
  }));
  const joint = { schema: "gazette-joint-record/1", book: review.book, report: review.report,
    cutoff, review: digest(review), signed };
  const envelope = { checksum: digest(joint), joint };
  await writeNew(output, envelope);
  return envelope;
}

export async function verifyJoint(reportPath: string, cataloguePath: string, packetPath: string,
  output: string) {
  const saved = fields(await jsonInput(output, 16 * 1024 * 1024), ["checksum", "joint"], "joint envelope");
  const joint = fields(saved.joint, ["schema", "book", "report", "cutoff", "review", "signed"], "joint record");
  if (joint.schema !== "gazette-joint-record/1" || saved.checksum !== digest(joint)) {
    throw new Error("invalid saved joint record");
  }
  const cutoff = integer(joint.cutoff, "cutoff");
  const review = await jointDesk(reportPath, cataloguePath, packetPath, cutoff);
  if (digest(review) !== joint.review || review.report !== joint.report) {
    throw new Error("joint review differs from the saved record");
  }
  const signedNow = review.findings.filter(row => row.status === "signed").length;
  if (!Array.isArray(joint.signed) || joint.signed.length !== signedNow) {
    throw new Error("joint signoff set differs from the saved record");
  }
  return { verified: true, checksum: saved.checksum as string, signed: signedNow };
}
