import { digest, readReport, writeNew, type Report } from "./archive.js";
import { fields, identifier, integer, order, readRules, rows } from "./catalogue.js";
import { jsonInput } from "./inputs.js";

type ReviewedJoint = Report["articles"][number]["joints"][number];

interface Consent {
  id: string;
  article: string;
  revision: number;
  passage: string;
  then: string;
  group: string;
  language: string;
  start: number;
  stop: number;
  received: number;
}

interface Correction {
  id: string;
  article: string;
  revision: number;
  passage: string;
  from: number;
  to: number;
  proposed: string;
  editor: string;
  received: number;
}

function parseConsent(value: unknown): Consent {
  const row = fields(value, ["id", "article", "revision", "passage", "then", "group",
    "language", "start", "stop", "received"], "consent");
  const start = integer(row.start, "consent start");
  return {
    id: identifier(row.id, "consent"), article: identifier(row.article, "article"),
    revision: integer(row.revision, "edition", 1), passage: identifier(row.passage, "passage"),
    then: identifier(row.then, "second passage"), group: identifier(row.group, "stamp group"),
    language: identifier(row.language, "language"), start,
    stop: integer(row.stop, "consent stop", start + 1),
    received: integer(row.received, "consent receipt"),
  };
}

function parseCorrection(value: unknown): Correction {
  const row = fields(value, ["id", "article", "revision", "passage", "from", "to",
    "proposed", "editor", "received"], "correction");
  const from = integer(row.from, "start");
  if (typeof row.proposed !== "string" || !row.proposed.trim()
      || Buffer.byteLength(row.proposed) > 4096 || row.proposed.includes("\0")) {
    throw new Error("invalid proposed text");
  }
  return {
    id: identifier(row.id, "correction"), article: identifier(row.article, "article"),
    revision: integer(row.revision, "edition", 1), passage: identifier(row.passage, "passage"),
    from, to: integer(row.to, "end", from + 1), proposed: row.proposed,
    editor: identifier(row.editor, "editor"), received: integer(row.received, "correction receipt"),
  };
}

function sameJoint(consent: Consent, article: string, revision: number, joint: ReviewedJoint) {
  return consent.article === article && consent.revision === revision
    && consent.passage === joint.passage && consent.then === joint.then;
}

function touchesJoint(correction: Correction, article: string, revision: number, joint: ReviewedJoint) {
  if (correction.article !== article || correction.revision !== revision) return false;
  const firstHit = correction.passage === joint.passage
    && correction.from < joint.to && joint.from < correction.to;
  const secondHit = correction.passage === joint.then
    && correction.from < joint.thenTo && joint.thenFrom < correction.to;
  return firstHit || secondHit;
}

function distinct<T>(records: T[]) {
  const unique = [...new Map(records.map(row => [digest(row), row])).values()];
  return { unique, repeats: records.length - unique.length };
}

type GroupState = "clear" | "missing" | "disputed" | "half_declaration" | "language_mismatch" | "range_mismatch";

function classifyGroup(records: Consent[], joint: ReviewedJoint) {
  if (!records.length) return { state: "missing" as GroupState, repeats: 0 };
  const { unique, repeats } = distinct(records);
  if (unique.length > 1) return { state: "disputed" as GroupState, repeats };
  const [consent] = unique;
  if (consent.language !== joint.language) return { state: "language_mismatch" as GroupState, repeats };
  if (consent.start === joint.start && consent.stop === joint.stop) {
    return { state: "clear" as GroupState, repeats };
  }
  const inside = consent.start >= joint.start && consent.stop <= joint.stop;
  return { state: (inside ? "half_declaration" : "range_mismatch") as GroupState, repeats };
}

export async function jointDesk(archive: string, catalogue: string, intake: string, cutoff: number) {
  const { checksum, report } = await readReport(archive);
  integer(cutoff, "joint cutoff", report.cutoff);
  const rules = readRules(await jsonInput(catalogue));
  if (digest(rules) !== report.catalogue) throw new Error("catalogue changed");
  const value = fields(await jsonInput(intake), ["schema", "report", "consents", "corrections"], "joint intake");
  if (value.schema !== "gazette-joints/1" || value.report !== checksum) {
    throw new Error("joint intake refers to another report");
  }
  const consents = rows(value.consents, 5000, parseConsent).filter(row => row.received <= cutoff);
  const corrections = rows(value.corrections, 5000, parseCorrection).filter(row => row.received <= cutoff);
  const stamps = new Map(rules.stamps.map(row => [row.article + "/" + row.passage, row.group]));
  const matchedConsents = new Set<Consent>();
  const neededConsents = new Set<Consent>();
  const matchedCorrections = new Set<Correction>();
  const findings = [];
  for (const article of report.articles) {
    for (const joint of article.joints) {
      const required = [
        { segment: "first" as const, group: stamps.get(article.article + "/" + joint.passage) ?? null },
        { segment: "second" as const, group: stamps.get(article.article + "/" + joint.then) ?? null },
      ];
      const addressed = consents.filter(row => sameJoint(row, article.article, article.revision, joint));
      for (const row of addressed) matchedConsents.add(row);
      const groups = [...new Set(required.flatMap(slot => slot.group === null ? [] : [slot.group]))]
        .sort(order).map(group => {
          const records = addressed.filter(row => row.group === group);
          for (const row of records) neededConsents.add(row);
          return { group, ...classifyGroup(records, joint) };
        });
      const relevant = corrections.filter(row => touchesJoint(row, article.article, article.revision, joint));
      for (const row of relevant) matchedCorrections.add(row);
      const correctionFindings = [];
      let worstCorrection: "none" | "pending" | "disputed" = "none";
      for (const id of [...new Set(relevant.map(row => row.id))].sort(order)) {
        const { unique, repeats } = distinct(relevant.filter(row => row.id === id));
        if (unique.length > 1) {
          correctionFindings.push({ id, state: "disputed", repeats });
          worstCorrection = "disputed";
        } else {
          const [correction] = unique;
          correctionFindings.push({ id, state: "pending", repeats, passage: correction.passage,
            from: correction.from, to: correction.to });
          if (worstCorrection === "none") worstCorrection = "pending";
        }
      }
      const status =
        joint.status !== "approved" ? "media_pending"
        : required.some(slot => slot.group === null) ? "unstamped"
        : worstCorrection === "disputed" ? "correction_disputed"
        : worstCorrection === "pending" ? "correction_pending"
        : groups.some(row => row.state === "disputed") ? "consent_disputed"
        : groups.every(row => row.state === "clear") ? "signed"
        : "awaiting_consent";
      findings.push({
        article: article.article, revision: article.revision,
        passage: joint.passage, from: joint.from, to: joint.to,
        then: joint.then, thenFrom: joint.thenFrom, thenTo: joint.thenTo,
        start: joint.start, stop: joint.stop,
        medium: joint.selected ?? null, language: joint.language ?? null,
        reviewStatus: joint.status,
        stamps: { first: required[0].group, second: required[1].group },
        groups, corrections: correctionFindings, status,
      });
    }
  }
  findings.sort((a, b) => order(a.article, b.article) || order(a.passage, b.passage)
    || order(a.then, b.then) || a.from - b.from || a.thenFrom - b.thenFrom);
  const signed = findings.filter(row => row.status === "signed")
    .map(({ reviewStatus: _reviewStatus, stamps: _stamps, groups: _groups, corrections: _corrections,
      status: _status, ...placement }) => placement);
  const unknownConsents = consents.filter(row => !matchedConsents.has(row)).map(row => row.id);
  const misdirectedConsents = consents.filter(row => matchedConsents.has(row) && !neededConsents.has(row))
    .map(row => row.id);
  const unrelatedCorrections = corrections.filter(row => !matchedCorrections.has(row)).map(row => row.id);
  return {
    schema: "gazette-joint-desk/1" as const,
    book: report.book,
    report: checksum,
    catalogue: digest(rules),
    cutoff,
    joints: findings,
    signed,
    unknownConsents: [...new Set(unknownConsents)].sort(order),
    misdirectedConsents: [...new Set(misdirectedConsents)].sort(order),
    unrelatedCorrections: [...new Set(unrelatedCorrections)].sort(order),
  };
}

export type JointDesk = Awaited<ReturnType<typeof jointDesk>>;

export async function issueJoint(archive: string, catalogue: string, intake: string, cutoff: number, output: string) {
  const desk = await jointDesk(archive, catalogue, intake, cutoff);
  const envelope = { checksum: digest(desk), desk };
  await writeNew(output, envelope);
  return envelope;
}

export async function readJointDesk(file: string) {
  const decoded = fields(await jsonInput(file, 32 * 1024 * 1024), ["checksum", "desk"], "joint sign-off");
  if (decoded.checksum !== digest(decoded.desk)) throw new Error("joint sign-off checksum mismatch");
  const desk = fields(decoded.desk, ["schema", "book", "report", "catalogue", "cutoff", "joints",
    "signed", "unknownConsents", "misdirectedConsents", "unrelatedCorrections"], "joint desk");
  if (desk.schema !== "gazette-joint-desk/1" || !Array.isArray(desk.joints) || !Array.isArray(desk.signed)) {
    throw new Error("invalid joint desk content");
  }
  identifier(desk.book, "book");
  integer(desk.cutoff, "cutoff");
  return { checksum: decoded.checksum as string, desk: desk as unknown as JointDesk };
}
