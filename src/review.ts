import { coverage, order, type Medium, type Window } from "./catalogue.js";
import type { Citation, Joint } from "./edition.js";
import type { SourceEdition } from "./receipts.js";

interface Selection {
  id: string;
  status: "available" | "missing" | "not_received" | "withdrawn" | "wrong_language" | "outside_media" | "missing_coverage";
  gaps: Window[];
}

function candidate(media: ReadonlyMap<string, Medium>, id: string, cite: Citation, language: string, cutoff: number): Selection {
  const medium = media.get(id);
  const outcome = (status: Selection["status"], gaps: Window[] = []) => ({ id, status, gaps });
  if (!medium) return outcome("missing");
  if (medium.received > cutoff) return outcome("not_received");
  if (medium.withdrawn !== undefined && medium.withdrawn <= cutoff) return outcome("withdrawn");
  if (!medium.languages.includes(language)) return outcome("wrong_language");
  if (medium.duration < cite.stop) return outcome("outside_media");
  const gaps = coverage(medium.available, cite);
  return outcome(gaps.length ? "missing_coverage" : "available", gaps);
}

interface Claim {
  from: number;
  to: number;
  owner: Citation | Joint;
}

function conflicting(groups: Map<string, Claim[]>): ReadonlySet<Citation | Joint> {
  const result = new Set<Citation | Joint>();
  for (const claims of groups.values()) {
    const sorted = claims.slice().sort((a, b) => a.from - b.from || a.to - b.to);
    let longest: Claim | undefined;
    for (const row of sorted) {
      if (longest && row.from < longest.to) {
        result.add(longest.owner);
        result.add(row.owner);
      }
      if (!longest || row.to > longest.to) longest = row;
    }
  }
  return result;
}

interface Finding {
  passage: string;
  from: number;
  to: number;
  status: "approved" | "alternate" | "unresolved" | "bad_passage" | "bad_excerpt" | "clash";
  start: number;
  stop: number;
  location: { begin: number; end: number };
  review: Selection[];
  selected?: string;
  quoted?: string;
}

interface JointFinding {
  passage: string;
  from: number;
  to: number;
  then: string;
  thenFrom: number;
  thenTo: number;
  status: "approved" | "unresolved" | "bad_passage" | "bad_excerpt" | "not_adjacent" |
    "language_mismatch" | "broken_span" | "clash" | "backup_missing" | "backup_short";
  language?: string;
  start: number;
  stop: number;
  location: { begin: number; end: number };
  review: Selection[];
  selected?: string;
  quoted?: string;
}

export function review(source: SourceEdition, media: ReadonlyMap<string, Medium>, cutoff: number) {
  const article = source.edition;
  const passages = new Map(article.passages.map(item => [item.id, { row: item, glyphs: Array.from(item.text) }]));
  const sequence = new Map(article.passages.map((item, index) => [item.id, index]));
  const outcomes: Finding[] = [];
  const claims = new Map<string, Claim[]>();
  const claim = (passage: string, entry: Claim) => {
    const before = claims.get(passage) ?? [];
    before.push(entry);
    claims.set(passage, before);
  };
  for (const cite of article.citations) {
    const match = passages.get(cite.passage);
    if (!match || cite.to > match.glyphs.length) continue;
    claim(cite.passage, { from: cite.from, to: cite.to, owner: cite });
  }
  for (const joint of article.joints) {
    const first = passages.get(joint.passage);
    const second = passages.get(joint.then);
    if (!first || !second || joint.to > first.glyphs.length || joint.thenTo > second.glyphs.length) continue;
    claim(joint.passage, { from: joint.from, to: joint.to, owner: joint });
    claim(joint.then, { from: joint.thenFrom, to: joint.thenTo, owner: joint });
  }
  const overlaps = conflicting(claims);
  for (const cite of article.citations) {
    const p = passages.get(cite.passage);
    const base = { passage: cite.passage, from: cite.from, to: cite.to, start: cite.start, stop: cite.stop,
      location: { begin: cite.begin, end: cite.end }, review: [] as Selection[] };
    if (!p) {
      outcomes.push({ ...base, status: "bad_passage" });
      continue;
    }
    if (cite.to > p.glyphs.length) {
      outcomes.push({ ...base, status: "bad_excerpt" });
      continue;
    }
    const text = p.glyphs.slice(cite.from, cite.to).join("");
    if (overlaps.has(cite)) {
      outcomes.push({ ...base, status: "clash", quoted: text });
      continue;
    }
    const picks = [candidate(media, cite.medium, cite, p.row.language, cutoff)];
    if (cite.alternate) picks.push(candidate(media, cite.alternate, cite, p.row.language, cutoff));
    const choice = picks.findIndex(item => item.status === "available");
    outcomes.push({ ...base, status: choice < 0 ? "unresolved" : choice === 0 ? "approved" : "alternate",
      review: picks, quoted: text, ...(choice < 0 ? {} : { selected: picks[choice].id }) });
  }
  const joints: JointFinding[] = [];
  for (const joint of article.joints) {
    const base = { passage: joint.passage, from: joint.from, to: joint.to, then: joint.then,
      thenFrom: joint.thenFrom, thenTo: joint.thenTo, start: joint.start, stop: joint.stop,
      location: { begin: joint.begin, end: joint.end }, review: [] as Selection[] };
    const first = passages.get(joint.passage);
    const second = passages.get(joint.then);
    if (!first || !second) {
      joints.push({ ...base, status: "bad_passage" });
      continue;
    }
    if (joint.to > first.glyphs.length || joint.thenTo > second.glyphs.length) {
      joints.push({ ...base, status: "bad_excerpt" });
      continue;
    }
    const quoted = first.glyphs.slice(joint.from, joint.to).join("")
      + second.glyphs.slice(joint.thenFrom, joint.thenTo).join("");
    if (sequence.get(joint.then) !== sequence.get(joint.passage)! + 1) {
      joints.push({ ...base, status: "not_adjacent", quoted });
      continue;
    }
    if (first.row.language !== second.row.language) {
      joints.push({ ...base, status: "language_mismatch", quoted });
      continue;
    }
    const language = first.row.language;
    const rest = { ...base, language, quoted };
    if (joint.to !== first.glyphs.length || joint.thenFrom !== 0) {
      joints.push({ ...rest, status: "broken_span" });
      continue;
    }
    if (overlaps.has(joint)) {
      joints.push({ ...rest, status: "clash" });
      continue;
    }
    const picks = [candidate(media, joint.medium, joint, language, cutoff)];
    if (joint.alternate) picks.push(candidate(media, joint.alternate, joint, language, cutoff));
    if (picks[0].status !== "available") joints.push({ ...rest, status: "unresolved", review: picks });
    else if (!joint.alternate) joints.push({ ...rest, status: "backup_missing", review: picks });
    else if (picks[1].status !== "available") joints.push({ ...rest, status: "backup_short", review: picks });
    else joints.push({ ...rest, status: "approved", review: picks, selected: joint.medium });
  }
  return { article: article.article, revision: article.revision, source: source.source,
    edition: { begin: article.begin, end: article.end, checksum: source.checksum },
    passages: article.passages.map(({ id, language, begin, end }) => ({ id, language, begin, end }))
      .sort((a, b) => order(a.id, b.id)), outcomes, joints };
}
