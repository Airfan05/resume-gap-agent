import { chatJSON } from "./llm.mjs";
import { getConfig } from "./config.mjs";
import { redact } from "./redact.mjs";
import { SYSTEM_PROMPT, CRITIC_PROMPT, proposeUserPrompt, criticUserPrompt } from "./prompts.mjs";
import {
  normalizeModelOutput,
  validateRequirements,
  validateStrengths,
  applyCorrections,
  dedupeBySkill,
  composeAnalysis,
  ModelError
} from "./report.mjs";
import { newRunId } from "./store.mjs";
import { findEvidenceSpans } from "./evidence.mjs";

function clip(text, max) {
  const value = String(text || "");
  return value.length > max ? `${value.slice(0, max)}\n[truncated]` : value;
}

// Propose, probe, compose. The schema retry only fires on an unusable reply, the
// validator only downgrades, and duplicate skills are merged before scoring so a
// repeated requirement cannot be counted twice.
export async function analyze({ resumeText, resumeName, job }, { chat = chatJSON } = {}) {
  const started = Date.now();
  const cfg = getConfig();
  const resume = redact(resumeText);
  const posting = redact(clip(job.text, 14000));
  const notes = [];
  const userPrompt = proposeUserPrompt({ resumeText: clip(resume, 16000), jobText: posting });

  let proposeCalls = 0;
  const propose = async (extra = "") => {
    proposeCalls += 1;
    const res = await chat({ system: SYSTEM_PROMPT, user: extra ? `${userPrompt}\n\n${extra}` : userPrompt });
    return { res, data: normalizeModelOutput(res.data) };
  };

  let proposed;
  let normalized;
  try {
    ({ res: proposed, data: normalized } = await propose());
  } catch (err) {
    if (!(err instanceof ModelError)) throw err;
    notes.push(`propose retried after schema failure: ${err.message}`);
    ({ res: proposed, data: normalized } = await propose(
      `Your previous reply was rejected: ${err.message}. Return 5 to 20 requirements in the required JSON shape.`
    ));
  }

  if (normalized.requirements.length < 5 && proposeCalls < 2) {
    notes.push(`propose retried for coverage: only ${normalized.requirements.length} requirements`);
    ({ res: proposed, data: normalized } = await propose(
      `You returned ${normalized.requirements.length} requirements. Cover every distinct requirement in the posting, between 5 and 20.`
    ));
  }

  const probeNotes = [];
  let probe = validateRequirements(normalized.requirements, { resumeText: resume, jobText: job.text });
  probeNotes.push(...probe.notes);

  if (proposeCalls < 2 && (probe.notes.some((note) => note.startsWith("dropped") || note.includes("downgraded from met to partial")) || probe.requirements.length < 5)) {
    notes.push("repair pass after validator feedback");
    const repair = await propose(
      `The validator rejected or downgraded part of your last answer: ${probe.notes.join("; ")}. Keep the posting's own wording, cover every distinct requirement, and quote the resume verbatim in a line that names the skill.`
    );
    const again = validateRequirements(repair.data.requirements, { resumeText: resume, jobText: job.text });
    if (again.requirements.length >= probe.requirements.length) {
      probe = again;
      normalized = repair.data;
      proposed = repair.res;
      notes.push(...again.notes);
    }
  }
  notes.push(...probeNotes);
  const trace = [
    { stage: "propose", calls: proposeCalls, proposed: normalized.requirements.length },
    { stage: "probe", kept: probe.requirements.length, notes: probe.notes.length }
  ];
  const candidates = Object.fromEntries(
    probe.requirements.map((req) => [req.id, findEvidenceSpans(resume, req.text, 2, req.skill)])
  );

  let corrections = 0;
  let criticOk = true;
  try {
    const critique = await chat({
      system: CRITIC_PROMPT,
      user: criticUserPrompt({
        resumeText: clip(resume, 12000),
        jobText: redact(clip(job.text, 10000)),
        requirements: probe.requirements,
        notes: probe.notes,
        candidates
      }),
      temperature: 0
    });
    corrections = applyCorrections(probe.requirements, critique.data?.corrections, resume).applied;
  } catch (err) {
    criticOk = false;
    notes.push(`critic pass skipped: ${err.message}`);
  }
  trace.push({ stage: "critic", ok: criticOk, corrections });

  const merged = dedupeBySkill(probe.requirements);
  let requirements = merged;
  try {
    const again = validateRequirements(merged, { resumeText: resume, jobText: job.text });
    if (again.requirements.length > 0) {
      requirements = again.requirements;
      notes.push(...again.notes.filter((note) => /dropped|downgraded/.test(note)));
    }
  } catch {
    requirements = merged;
  }
  const strengths = validateStrengths(normalized.strengths, resume);
  trace.push({ stage: "compose", requirements: requirements.length, deduped: merged.length - requirements.length });

  return composeAnalysis({
    id: newRunId(),
    requirements,
    strengths,
    summary: normalized.summary,
    job: {
      title: normalized.role_title || job.title || "Job posting",
      company: normalized.company || job.company || "",
      url: job.url || "",
      source: job.source,
      chars: job.text.length
    },
    resume: { name: resumeName === "pasted resume" ? "pasted resume" : "saved resume", chars: resumeText.length },
    model: proposed.model || cfg.model,
    elapsedMs: Date.now() - started,
    harness: {
      passes: proposeCalls + (criticOk ? 1 : 0),
      corrections,
      deduped: probe.requirements.length - requirements.length,
      notes,
      trace
    }
  });
}
