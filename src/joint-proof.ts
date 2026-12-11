import { digest } from "./archive.js";
import { fields, identifier, integer, order, rows } from "./catalogue.js";
import { jsonInput } from "./inputs.js";
import { checkPages } from "./page-proof.js";

interface JointProof {
  request: string;
  page: number;
  panel: string;
  medium: string;
  spare: string | null;
  checkedAt: number;
}

type JointAssessment = "joint_verified" | "before_joint_signoff" | "unknown_request" |
  "out_of_date_request" | "wrong_joint_medium" | "wrong_spare" | "joint_panel_reused";

interface JointOutcome {
  code: JointAssessment;
  proof: JointProof;
}

async function readJointRecord(path: string) {
  const envelope = fields(await jsonInput(path, 16 * 1024 * 1024), ["checksum", "joint"], "joint envelope");
  if (typeof envelope.checksum !== "string" || envelope.checksum !== digest(envelope.joint)) {
    throw new Error("joint record checksum mismatch");
  }
  const joint = fields(envelope.joint, ["schema", "book", "report", "cutoff", "review", "signed"], "joint record");
  if (joint.schema !== "gazette-joint-record/1") throw new Error("invalid joint record version");
  const signed = rows(joint.signed, 2000, (raw: unknown) => {
    const row = fields(raw, ["id", "article", "revision", "passages", "medium", "spare", "range", "authorizations"],
      "signed joint narration");
    const range = fields(row.range, ["start", "stop"], "joint range");
    const start = integer(range.start, "range start");
    return {
      id: identifier(row.id, "joint request"), article: identifier(row.article, "article"),
      revision: integer(row.revision, "edition", 1),
      passages: rows(row.passages, 2, (item: unknown) => {
        const passage = fields(item, ["id", "group"], "signed passage");
        return { id: identifier(passage.id, "passage"), group: identifier(passage.group, "group") };
      }),
      medium: identifier(row.medium, "joint medium"),
      spare: row.spare === null ? null : identifier(row.spare, "spare medium"),
      range: { start, stop: integer(range.stop, "range stop", start + 1) },
      authorizations: rows(row.authorizations, 64, (item: unknown) => {
        const auth = fields(item, ["group", "passage", "observed"], "joint authorization");
        return { group: identifier(auth.group, "group"), passage: identifier(auth.passage, "passage"),
          observed: integer(auth.observed, "authorization observation") };
      }),
    };
  });
  return { checksum: envelope.checksum as string, joint: joint as unknown as {
    schema: string; book: string; report: string; cutoff: number; review: string;
  }, signed };
}

function readProof(raw: unknown): JointProof {
  const row = fields(raw, ["request", "page", "panel", "medium", "spare", "checkedAt"], "joint page proof");
  return {
    request: identifier(row.request, "joint request"), page: integer(row.page, "page", 1, 50_000),
    panel: identifier(row.panel, "panel"), medium: identifier(row.medium, "confirmed medium"),
    spare: row.spare === null ? null : identifier(row.spare, "confirmed spare"),
    checkedAt: integer(row.checkedAt, "proof minute"),
  };
}

/**
 * Checks physical proofs for joint narrations. A joint narration printed on its own dedicated joint
 * panel is verified; one pasted onto a regular single-passage panel is flagged as joint_panel_reused.
 * The single-passage packet is rechecked independently through checkPages, so neighbouring panels of
 * the same material keep their own byte-for-byte audit and neither panel stream certifies the other.
 */
export async function checkJointPages(jointPath: string, jointProofPath: string, singleArchive: string,
  singleProofPath: string, at: number) {
  integer(at, "proof cutoff", 0);
  const record = await readJointRecord(jointPath);
  integer(at, "proof cutoff", record.joint.cutoff);
  const packet = fields(await jsonInput(jointProofPath), ["schema", "book", "record", "proofs"],
    "joint page packet");
  if (packet.schema !== "gazette-joint-pages/1" || packet.record !== record.checksum
    || packet.book !== record.joint.book) {
    throw new Error("joint proofs refer to a different joint record");
  }
  const proofs = rows(packet.proofs, 20_000, readProof)
    .filter(proof => proof.checkedAt <= at)
    .sort((a, b) => a.page - b.page || order(a.panel, b.panel) || order(a.request, b.request));
  const signed = new Map(record.signed.map(item => [item.id, item]));

  // Independent re-audit of the regular single-passage panels.
  const single = await checkPages(singleArchive, singleProofPath, at);
  const singlePanels = new Set(single.pages.flatMap(page => page.panels.map(panel => panel.panel)));

  const audit: JointOutcome[] = proofs.map(proof => {
    const target = signed.get(proof.request);
    if (!target) return { code: "unknown_request", proof };
    if (proof.checkedAt < record.joint.cutoff) return { code: "before_joint_signoff", proof };
    if (proof.medium !== target.medium) return { code: "wrong_joint_medium", proof };
    if (proof.spare !== target.spare) return { code: "wrong_spare", proof };
    // A joint narration pasted onto an original single-passage panel, not its own joint panel.
    if (singlePanels.has(proof.panel)) return { code: "joint_panel_reused", proof };
    return { code: "joint_verified", proof };
  });

  // A joint panel may carry only one joint narration.
  const seen = new Map<string, string>();
  for (const outcome of audit) {
    if (outcome.code !== "joint_verified") continue;
    const panelKey = outcome.proof.page + "/" + outcome.proof.panel;
    if (seen.has(panelKey) && seen.get(panelKey) !== outcome.proof.request) outcome.code = "joint_panel_reused";
    seen.set(panelKey, outcome.proof.request);
  }

  const confirmed = new Set(audit.filter(row => row.code === "joint_verified").map(row => row.proof.request));
  const missing = record.signed
    .filter(item => !confirmed.has(item.id))
    .map(item => ({ request: item.id, article: item.article, passages: item.passages.map(row => row.id) }));
  return {
    schema: "gazette-joint-pages-audit/1", book: record.joint.book, record: record.checksum, cutoff: at,
    proofChecksum: digest(proofs), audit, missing,
    singlePassage: { checksum: single.proofChecksum,
      verifiedPanels: [...singlePanels].sort(order).map(panel => "panel:" + panel),
      missing: single.missing.length },
  };
}
